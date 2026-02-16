import { EventEmitter } from "node:events";

function normalizeWsUrl(tokenInfo) {
  const url =
    tokenInfo?.["websocket-url"] ||
    tokenInfo?.websocket_url ||
    tokenInfo?.["dxlink-url"] ||
    tokenInfo?.dxlink_url ||
    "";
  return String(url || "").trim();
}

function pickPrice(value) {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function extractTicksFromPayload(payload) {
  const ticks = [];
  if (!payload || typeof payload !== "object") return ticks;

  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const row of node) walk(row);
      return;
    }

    const symbol =
      node.symbol ||
      node.eventSymbol ||
      node.streamerSymbol ||
      node["streamer-symbol"] ||
      node.underlying ||
      "";
    const bid = pickPrice(node.bidPrice ?? node.bid ?? node.bestBidPrice);
    const ask = pickPrice(node.askPrice ?? node.ask ?? node.bestAskPrice);
    const last = pickPrice(node.last ?? node.lastPrice ?? node.price);
    const mark = pickPrice(node.mark ?? node.markPrice);
    const mid = bid !== null && ask !== null ? (bid + ask) / 2 : null;
    const px = mark ?? last ?? mid ?? bid ?? ask;
    if (symbol && px !== null) {
      ticks.push({ symbol: String(symbol).toUpperCase(), price: Number(px) });
    }

    for (const value of Object.values(node)) {
      if (value && typeof value === "object") walk(value);
    }
  };

  walk(payload);
  return ticks;
}

export class LiveQuoteStream extends EventEmitter {
  constructor({ client, logger = console } = {}) {
    super();
    this.client = client;
    this.logger = logger;
    this.ws = null;
    this.token = "";
    this.wsUrl = "";
    this.symbols = new Set();
    this.quoteMap = new Map();
    this.connected = false;
    this.reconnectTimer = null;
    this.reconnectMs = 4000;
    this.closedManually = false;
    this.keepaliveTimer = null;
    this.lastTickAtMs = 0;
  }

  setClient(client) {
    this.client = client;
  }

  async ensureConnected(symbols = []) {
    for (const s of symbols) {
      if (s) this.symbols.add(String(s).toUpperCase());
    }
    if (this.ws && this.connected) {
      this.sendSubscriptions([...this.symbols]);
      return;
    }
    await this.connect();
  }

  async connect() {
    if (!this.client) throw new Error("LiveQuoteStream requires a client");
    this.closedManually = false;
    await this.client.authenticate();
    const tokenPayload = await this.client.getApiQuoteToken();
    this.token = tokenPayload?.token || tokenPayload?.["token"] || "";
    this.wsUrl = normalizeWsUrl(tokenPayload);
    if (!this.wsUrl) throw new Error("No websocket URL in /api-quote-tokens response");

    this.ws = new WebSocket(this.wsUrl);
    this.ws.addEventListener("open", () => {
      this.connected = true;
      this.emit("status", { connected: true });
      this.sendAuthAndSetup();
      this.sendSubscriptions([...this.symbols]);
      if (this.keepaliveTimer) clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = setInterval(() => {
        this.sendRaw({ type: "KEEPALIVE", channel: 0 });
      }, 30000);
    });

    this.ws.addEventListener("message", (evt) => {
      try {
        const text = typeof evt.data === "string" ? evt.data : String(evt.data || "");
        if (!text.trim()) return;
        let payload = null;
        try {
          payload = JSON.parse(text);
        } catch {
          return;
        }
        const ticks = extractTicksFromPayload(payload);
        for (const tick of ticks) {
          this.quoteMap.set(tick.symbol, tick.price);
          this.lastTickAtMs = Date.now();
          this.emit("tick", tick);
        }
      } catch (error) {
        this.logger.warn(`quote stream parse error: ${error instanceof Error ? error.message : String(error)}`);
      }
    });

    this.ws.addEventListener("close", () => {
      this.connected = false;
      this.emit("status", { connected: false });
      if (this.keepaliveTimer) {
        clearInterval(this.keepaliveTimer);
        this.keepaliveTimer = null;
      }
      this.ws = null;
      if (!this.closedManually) this.scheduleReconnect();
    });

    this.ws.addEventListener("error", (error) => {
      this.logger.warn(`quote stream error: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  sendRaw(obj) {
    if (!this.ws || this.ws.readyState !== 1) return;
    try {
      this.ws.send(JSON.stringify(obj));
    } catch {
      // best effort
    }
  }

  sendAuthAndSetup() {
    this.sendRaw({ type: "SETUP", channel: 0, keepaliveTimeout: 60, acceptKeepaliveTimeout: 60, version: "0.1-js/1.0.0" });
    if (this.token) this.sendRaw({ type: "AUTH", channel: 0, token: this.token });
    this.sendRaw({
      type: "CHANNEL_REQUEST",
      channel: 1,
      service: "FEED",
      parameters: { contract: "AUTO" },
    });
    this.sendRaw({
      type: "FEED_SETUP",
      channel: 1,
      acceptAggregationPeriod: 1.0,
      acceptDataFormat: "COMPACT",
      acceptEventFields: { Quote: ["eventSymbol", "bidPrice", "askPrice"], Trade: ["eventSymbol", "price"] },
    });
  }

  sendSubscriptions(symbols) {
    const normalized = symbols.filter(Boolean).map((s) => String(s).toUpperCase());
    if (!normalized.length) return;
    this.sendRaw({ action: "subscribe", symbols: normalized });
    this.sendRaw({ type: "subscribe", symbols: normalized });
    this.sendRaw({ type: "FEED_SUBSCRIPTION", channel: 1, add: normalized.map((s) => ({ type: "Quote", symbol: s })) });
    this.sendRaw({ type: "FEED_SUBSCRIPTION", channel: 1, add: normalized.map((s) => ({ type: "Trade", symbol: s })) });
  }

  scheduleReconnect() {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      try {
        await this.connect();
      } catch (error) {
        this.logger.warn(`quote stream reconnect failed: ${error instanceof Error ? error.message : String(error)}`);
        this.scheduleReconnect();
      }
    }, this.reconnectMs);
  }

  close() {
    this.closedManually = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // best effort
      }
    }
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
    this.ws = null;
    this.connected = false;
  }

  getQuote(symbol) {
    return this.quoteMap.get(String(symbol || "").toUpperCase());
  }
}
