import { EventEmitter } from 'node:events';

// Notifications invalidate REST snapshots; they never replace reconciled accounting.
export class AccountStream extends EventEmitter {
  constructor({WebSocketImpl=globalThis.WebSocket,random=Math.random,now=Date.now}={}) {
    super(); Object.assign(this,{WebSocketImpl,random,now});
    this.state='DISCONNECTED'; this.attempt=0; this.generation=0; this.stopped=true;
  }
  async ensureConnected(client,account) {
    if (this.account===account && !this.stopped && ['LIVE','CONNECTING','RECONNECTING'].includes(this.state)) return;
    this.close(); this.stopped=false; this.client=client; this.account=account;
    await this.connect();
  }
  status(state) { this.state=state; this.emit('status',{state,account:this.account}); }
  async connect() {
    if(this.stopped) return;
    const generation=++this.generation;
    this.status('CONNECTING');
    try {
      await this.client.authenticate();
      if(this.stopped || generation!==this.generation) return;
      const base=new URL(this.client.creds.baseUrl);
      if(!['api.tastyworks.com','api.tastytrade.com','api.cert.tastyworks.com'].includes(base.hostname)) throw new Error('Unsupported account-stream environment');
      const host=base.hostname.includes('.cert.')?'wss://streamer.cert.tastyworks.com':'wss://streamer.tastyworks.com';
      const socket=this.socket=new this.WebSocketImpl(host);
      this.openedAt=this.now(); this.lastMessageAt=this.now();
      this.watchdog=setInterval(()=>{if(this.now()-this.lastMessageAt>65000 || (this.state!=='LIVE' && this.now()-this.openedAt>15000)) this.disconnect();},5000);
      this.watchdog.unref?.();
      socket.addEventListener('open',()=>{if(generation===this.generation) this.send('connect',[this.account]);});
      socket.addEventListener('message',event=>{
        if(generation!==this.generation) return;
        let message;try{message=JSON.parse(String(event.data));}catch{return;}
        this.lastMessageAt=this.now();
        if(message.status && message.status!=='ok') return this.disconnect();
        if(message.action==='connect' && message.status==='ok') {
          this.status('LIVE'); this.attempt=0; this.tokenAt=this.now();
          clearInterval(this.heartbeat);
          this.heartbeat=setInterval(()=>this.beat(),20000); this.heartbeat.unref?.();
          this.emit('invalidate',{account:this.account,reconnected:true});
        } else if(message.type && message.data?.['account-number']===this.account) {
          this.emit('invalidate',{account:this.account,type:message.type});
        }
      });
      socket.addEventListener('error',()=>{if(generation===this.generation)this.disconnect();});
      socket.addEventListener('close',()=>{if(generation===this.generation)this.disconnect();});
    }catch{if(generation===this.generation)this.disconnect();}
  }
  send(action,value) {
    if(this.socket?.readyState!==1)return;
    this.socket.send(JSON.stringify({action,...(value?{value}:{}),'auth-token':this.client.authHeaderValue?.() || 'Bearer '+this.client.accessToken,'request-id':this.now()}));
  }
  async beat() {
    if(this.renewing || this.stopped)return;
    if(this.now()-this.tokenAt>12*60000) {
      this.renewing=true;
      try{this.client.accessToken='';await this.client.authenticate();this.tokenAt=this.now();}catch{this.disconnect();}finally{this.renewing=false;}
    }
    if(this.state==='LIVE')this.send('heartbeat');
  }
  disconnect() {
    ++this.generation; clearInterval(this.watchdog);clearInterval(this.heartbeat);
    const socket=this.socket;this.socket=null;try{socket?.close();}catch{}
    if(this.stopped)return;
    this.status('RECONNECTING');
    clearTimeout(this.retry);
    const delay=Math.min(60000,1000*2**Math.min(this.attempt++,6))*(0.75+this.random()*0.5);
    this.retry=setTimeout(()=>this.connect(),delay);this.retry.unref?.();
  }
  close() {this.stopped=true;clearTimeout(this.retry);this.disconnect();this.status('DISCONNECTED');}
}
