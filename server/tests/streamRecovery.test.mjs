import fs from "node:fs";
const observedAcks=JSON.parse(fs.readFileSync(new URL("./fixtures/account-stream-acks.json",import.meta.url)));
import assert from 'node:assert/strict';
import { AccountStream } from '../src/lib/accountStream.js';
import { LiveQuoteStream } from '../src/lib/liveQuoteStream.js';
class Socket {
  static instances=[];
  constructor(url) {this.url=url;this.readyState=0;this.handlers={};this.sent=[];Socket.instances.push(this);}
  addEventListener(type,fn) {(this.handlers[type] ||= []).push(fn);}
  emit(type,value={}) {for(const fn of this.handlers[type] || [])fn(value);}
  open(){this.readyState=1;this.emit('open');}
  message(payload){this.emit('message',{data:JSON.stringify(payload)});}
  send(payload){this.sent.push(JSON.parse(payload));}
  close(){this.readyState=3;this.emit('close');}
}
const client={creds:{baseUrl:'https://api.cert.tastyworks.com'},accessToken:'secret',authenticate:async()=> 'secret',getApiQuoteToken:async()=>({token:'quote-secret','dxlink-url':'wss://example.test'})};
const account=new AccountStream({WebSocketImpl:Socket,random:()=>0});
let invalidations=0;account.on('invalidate',()=>invalidations++);
await account.ensureConnected(client,'A');
let socket=Socket.instances.at(-1);
assert.equal(socket.url,'wss://streamer.cert.tastyworks.com');
socket.open();assert.equal(account.state,'CONNECTING');
assert.equal(socket.sent[0].action,'connect');
assert.equal(socket.sent[0]['auth-token'],'Bearer secret');
assert.equal(socket.sent.some(message=>message.action==='heartbeat'),false);
socket.message(observedAcks.connect);
assert.equal(account.state,'LIVE');assert.equal(invalidations,1);
socket.message({type:'Order',data:{'account-number':'B'}});assert.equal(invalidations,1);
socket.message({type:'Order',data:{'account-number':'A'}});assert.equal(invalidations,2);
await account.beat();assert.equal(socket.sent.at(-1).action,'heartbeat');
socket.close();assert.equal(account.state,'RECONNECTING');assert.ok(account.retry);
account.close();assert.equal(account.state,'DISCONNECTED');
const dx=new LiveQuoteStream({client,WebSocketImpl:Socket,random:()=>0,logger:{warn(){}}});
await Promise.all([dx.ensureConnected(['A']),dx.ensureConnected(['A'])]);
socket=Socket.instances.at(-1);socket.open();assert.equal(dx.connected,false);
socket.message({type:'AUTH_STATE',state:'AUTHORIZED'});
assert.equal(dx.connected,false);
socket.message({type:'CHANNEL_OPENED',channel:3});
socket.message({type:'FEED_CONFIG',channel:3});
assert.equal(dx.connected,true);assert.equal(dx.health,'LIVE');
dx.ingestQuoteUpdate({symbol:'A',bid:1,ask:2});
dx.replaceSubscriptions(['B']);assert.ok(socket.sent.some(message=>message.remove?.some(event=>event.symbol==='A')));
assert.equal(dx.quoteDetailMap.has('A'),false);
socket.close();assert.equal(dx.connected,false);assert.equal(dx.health,'RECONNECTING');
dx.close();assert.equal(dx.health,'DISCONNECTED');
// A callback from the retired socket cannot authorize a closed session.
socket.message({type:'FEED_CONFIG',channel:3});assert.equal(dx.connected,false);
console.log('account stream and DXLink recovery: all passed');
