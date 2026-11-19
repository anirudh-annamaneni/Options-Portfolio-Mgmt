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

const FEED_CHANNEL = 3;
const EVENT_FIELDS = {
  Quote: ["eventType", "eventSymbol", "bidPrice", "askPrice"],
  Trade: ["eventType", "eventSymbol", "price"],
  Summary: ["eventType", "eventSymbol", "prevDayClosePrice", "dayClosePrice"],
  Greeks: ["eventType", "eventSymbol", "volatility", "delta", "gamma", "theta", "rho", "vega"],
};

function chunkArray(values, size) {
  if (!Array.isArray(values) || size <= 0) return [];
  const out = [];
  for (let i = 0; i + size <= values.length; i += size) {
    out.push(values.slice(i, i + size));
  }
  return out;
}

function normalizeSymbol(value) {
  return String(value || "").trim().toUpperCase();
}

function normalizeSymbolKey(value) {
  return normalizeSymbol(value).replace(/[^A-Z0-9]/g, "");
}

function extractQuoteUpdatesFromFeedData(payload, eventFields = EVENT_FIELDS) {
  const updates = [];
  if (!payload || payload.type !== "FEED_DATA" || !Array.isArray(payload.data)) return updates;

  const raw = payload.data;
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const eventType = String(raw[i] || "");
    const fields = eventFields[eventType];
    if (!fields) continue;
    const rowData = raw[i + 1];
    if (!Array.isArray(rowData)) continue;

    const rows = Array.isArray(rowData[0]) ? rowData : chunkArray(rowData, fields.length);
    for (const row of rows) {
      if (!Array.isArray(row) || row.length < fields.length) continue;
      const valueByField = {};
      for (let f = 0; f < fields.length; f += 1) {
        valueByField[fields[f]] = row[f];
      }
      const symbol = normalizeSymbol(valueByField.eventSymbol || "");
      if (!symbol) continue;
      if (eventType === "Quote") {
        const bid = pickPrice(valueByField.bidPrice);
        const ask = pickPrice(valueByField.askPrice);
        const mid = bid !== null && ask !== null ? (bid + ask) / 2 : bid ?? ask;
        updates.push({
          symbol,
          bid,
          ask,
          bidSize: pickPrice(valueByField.bidSize),
          askSize: pickPrice(valueByField.askSize),
          bidTime: pickPrice(valueByField.bidTime),
          askTime: pickPrice(valueByField.askTime),
          mid,
          price: mid !== null ? Number(mid) : null,
        });
      } else if (eventType === "Trade") {
        const px = pickPrice(valueByField.price);
        updates.push({
          symbol,
          last: px,
          tradeTime: pickPrice(valueByField.time),
          tradeSize: pickPrice(valueByField.size),
          price: px !== null ? Number(px) : null,
        });
      } else if (eventType === "Summary") {
        const priorClose = pickPrice(valueByField.prevDayClosePrice ?? valueByField.dayClosePrice);
        updates.push({
          symbol,
          priorClose,
          price: null,
        });
      } else if (eventType === "Greeks") {
        const volatility = pickPrice(valueByField.volatility);
        const delta = pickPrice(valueByField.delta);
        const gamma = pickPrice(valueByField.gamma);
        const theta = pickPrice(valueByField.theta);
        const rho = pickPrice(valueByField.rho);
        const vega = pickPrice(valueByField.vega);
        updates.push({
          symbol,
          volatility,
          greekTime: pickPrice(valueByField.time),
          delta,
          gamma,
          theta,
          rho,
          vega,
          price: null,
        });
      }
    }
  }

  return updates;
}

function extractQuoteUpdatesFromPayload(payload, eventFields = EVENT_FIELDS) {
  const fromFeed = extractQuoteUpdatesFromFeedData(payload, eventFields);
  if (fromFeed.length) return fromFeed;

  const updates = [];
  if (!payload || typeof payload !== "object") return updates;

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
    const priorClose = pickPrice(
      node.prevDayClosePrice ??
        node.previousClose ??
        node.previous_close ??
        node.priorClose ??
        node.prior_close ??
        node.close
    );
    const delta = pickPrice(node.delta);
    const gamma = pickPrice(node.gamma);
    const theta = pickPrice(node.theta);
    const vega = pickPrice(node.vega);
    const rho = pickPrice(node.rho);
    const volatility = pickPrice(node.volatility);
    const mid = bid !== null && ask !== null ? (bid + ask) / 2 : null;
    const px = mark ?? last ?? mid ?? bid ?? ask;
    const hasGreeks =
      delta !== null ||
      gamma !== null ||
      theta !== null ||
      vega !== null ||
      rho !== null ||
      volatility !== null;
    if (symbol && (px !== null || priorClose !== null || hasGreeks)) {
      updates.push({
        symbol: normalizeSymbol(symbol),
        bid,
        ask,
        last,
        mark,
        mid,
        priorClose,
        delta,
        gamma,
        theta,
        vega,
        rho,
        volatility,
        price: px !== null ? Number(px) : null,
      });
    }

    for (const value of Object.values(node)) {
      if (value && typeof value === "object") walk(value);
    }
  };

  walk(payload);
  return updates;
}

export class LiveQuoteStream extends EventEmitter {
  constructor({ client, logger = console, WebSocketImpl = globalThis.WebSocket, random = Math.random, eventFields = EVENT_FIELDS } = {}) {
    super();
    this.client = client;
    this.eventFields = eventFields;
    this.WebSocketImpl = WebSocketImpl;
    this.random = random;
    this.generation = 0;
    this.reconnectAttempt = 0;
    this.health = "DISCONNECTED";
    this.logger = logger;
    this.ws = null;
    this.token = "";
    this.wsUrl = "";
    this.symbols = new Set();
    this.quoteMap = new Map();
    this.quoteDetailMap = new Map();
    this.connected = false;
    this.reconnectTimer = null;
    this.reconnectMs = 4000;
    this.closedManually = false;
    this.keepaliveTimer = null;
    this.lastTickAtMs = 0;
    this.authenticated = false;
    this.feedChannelOpen = false;
    this.feedConfigured = false;
    this.subscribedSymbols = new Set();
  }

  setClient(client) {
    this.client = client;
  }

  replaceSubscriptions(symbols = []) {
    const desired = new Set(symbols.filter(Boolean).map(s => String(s).toUpperCase()));
    const remove = [...this.subscribedSymbols].filter(symbol => !desired.has(symbol));
    if (remove.length && this.feedConfigured) this.sendRaw({ type: "FEED_SUBSCRIPTION", channel: FEED_CHANNEL, remove: remove.flatMap(symbol => ["Quote", "Trade", "Summary", "Greeks"].map(type => ({type,symbol}))) });
    for (const symbol of remove) { this.subscribedSymbols.delete(symbol); this.quoteMap.delete(symbol); this.quoteDetailMap.delete(symbol); }
    this.symbols = desired;
    this.sendSubscriptions([...desired]);
  }

  async ensureConnected(symbols = []) {
    const normalized = [];
    for (const s of symbols) {
      if (!s) continue;
      const upper = String(s).toUpperCase();
      this.symbols.add(upper);
      normalized.push(upper);
    }
    if (this.reconnectTimer) return;
    const readyState = this.ws?.readyState;
    if (this.ws && (this.connected || readyState === 0 || readyState === 1)) {
      if (this.feedConfigured) {
        this.sendSubscriptions(normalized);
      }
      return;
    }
    await this.connect();
  }

  resetSessionState() {
    this.authenticated = false;
    this.feedChannelOpen = false;
    this.feedConfigured = false;
    this.subscribedSymbols = new Set();
  }

  async connect() {
    if (this.connecting) return this.connecting;
    this.connecting = this.connectOnce().catch(error => { if (!this.closedManually) this.scheduleReconnect(); throw error; }).finally(() => { this.connecting = null; });
    return this.connecting;
  }

  async connectOnce() {
    if (!this.client) throw new Error("LiveQuoteStream requires a client");
    this.closedManually = false;
    const generation = ++this.generation;
    this.health = "CONNECTING";
    this.connected = false;
    this.resetSessionState();
    await this.client.authenticate();
    const tokenPayload = await this.client.getApiQuoteToken();
    if (this.closedManually || generation !== this.generation) return;
    this.tokenBornAt = Date.now();
    this.entitlement = tokenPayload?.level || 'unknown';
    this.token = tokenPayload?.token || tokenPayload?.["token"] || "";
    this.wsUrl = normalizeWsUrl(tokenPayload);
    if (!this.wsUrl) throw new Error("No websocket URL in /api-quote-tokens response");
    if (!this.token) throw new Error("No token in /api-quote-tokens response");
    const WebSocketImpl = this.WebSocketImpl;
    if (!WebSocketImpl) {
      throw new Error("WebSocket runtime is not available in this Node version");
    }

    this.ws = new WebSocketImpl(this.wsUrl);
    const socket = this.ws;
    this.lastMessageAt = Date.now();
    clearTimeout(this.handshakeTimer);
    this.handshakeTimer = setTimeout(() => { if (generation === this.generation && !this.feedConfigured) socket.close(); }, 15000);
    this.handshakeTimer.unref?.();
    this.ws.addEventListener("open", () => {
      if (generation !== this.generation) return;
      this.sendSetup();
      if (this.keepaliveTimer) clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = setInterval(() => {
        if (Date.now() - this.lastMessageAt > 65000 || Date.now() - this.tokenBornAt > 23 * 3600000) { socket.close(); return; }
        this.sendRaw({ type: "KEEPALIVE", channel: 0 });
      }, 30000);
    });

    this.ws.addEventListener("message", (evt) => {
      if (generation !== this.generation) return;
      this.lastMessageAt = Date.now();
      try {
        const text = typeof evt.data === "string" ? evt.data : String(evt.data || "");
        if (!text.trim()) return;
        let payload = null;
        try {
          payload = JSON.parse(text);
        } catch {
          return;
        }
        this.handleProtocolMessage(payload);
        const updates = extractQuoteUpdatesFromPayload(payload, this.eventFields);
        for (const update of updates) {
          this.ingestQuoteUpdate(update);
          this.emit('observation', update);
        }
      } catch (error) {
        this.logger.warn(`quote stream parse error: ${error instanceof Error ? error.message : String(error)}`);
      }
    });

    this.ws.addEventListener("close", () => {
      if (generation !== this.generation) return;
      clearTimeout(this.handshakeTimer);
      this.health = this.closedManually ? "DISCONNECTED" : "RECONNECTING";
      this.quoteMap.clear();
      this.quoteDetailMap.clear();
      this.connected = false;
      this.resetSessionState();
      this.emit("status", { connected: false });
      if (this.keepaliveTimer) {
        clearInterval(this.keepaliveTimer);
        this.keepaliveTimer = null;
      }
      this.ws = null;
      if (!this.closedManually) this.scheduleReconnect();
    });

    this.ws.addEventListener("error", (error) => {
      if (generation !== this.generation) return;
      socket.close();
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

  sendSetup() {
    this.sendRaw({ type: "SETUP", channel: 0, keepaliveTimeout: 60, acceptKeepaliveTimeout: 60, version: "0.1-js/1.0.0" });
  }

  sendAuthorize() {
    if (this.token) this.sendRaw({ type: "AUTH", channel: 0, token: this.token });
  }

  requestFeedChannel() {
    this.sendRaw({
      type: "CHANNEL_REQUEST",
      channel: FEED_CHANNEL,
      service: "FEED",
      parameters: { contract: "AUTO" },
    });
  }

  setupFeed() {
    this.sendRaw({
      type: "FEED_SETUP",
      channel: FEED_CHANNEL,
      acceptAggregationPeriod: 0.1,
      acceptDataFormat: "COMPACT",
      acceptEventFields: this.eventFields,
    });
  }

  handleProtocolMessage(payload) {
    const type = String(payload?.type || "");
    if (!type) return;

    if (type === "ERROR") { this.ws?.close(); return; }
    if (type === "AUTH_STATE") {
      const state = String(payload?.state || "").toUpperCase();
      if (state === "UNAUTHORIZED") {
        if (this.authenticated) { this.ws?.close(); return; }
        this.sendAuthorize();
      } else if (state === "AUTHORIZED") {
        this.authenticated = true;
        this.requestFeedChannel();
      }
      return;
    }

    if (type === "CHANNEL_OPENED" && Number(payload?.channel) === FEED_CHANNEL) {
      this.feedChannelOpen = true;
      this.setupFeed();
      return;
    }

    if (type === "FEED_CONFIG" && Number(payload?.channel) === FEED_CHANNEL) {
      this.feedConfigured = true;
      this.connected = true;
      this.health = "LIVE";
      this.reconnectAttempt = 0;
      clearTimeout(this.handshakeTimer);
      this.emit("status", { connected: true });
      this.sendSubscriptions([...this.symbols]);
    }
  }

  sendSubscriptions(symbols) {
    const normalized = symbols.filter(Boolean).map((s) => String(s).toUpperCase());
    const add = normalized.filter((s) => !this.subscribedSymbols.has(s));
    if (!add.length || !this.feedConfigured) return;
    const firstSubscription = this.subscribedSymbols.size === 0;
    add.forEach((s) => this.subscribedSymbols.add(s));
    this.sendRaw({
      type: "FEED_SUBSCRIPTION",
      channel: FEED_CHANNEL,
      ...(firstSubscription ? { reset: true } : {}),
      add: add.flatMap((s) => [
        { type: "Quote", symbol: s },
        { type: "Trade", symbol: s },
        { type: "Summary", symbol: s },
        { type: "Greeks", symbol: s },
      ]),
    });
  }

  ingestQuoteUpdate(update = {}) {
    const symbol = normalizeSymbol(update.symbol);
    if (!symbol) return;
    const existing = this.quoteDetailMap.get(symbol) || {};
    const now = Date.now();

    const bid = pickPrice(update.bid);
    const ask = pickPrice(update.ask);
    const last = pickPrice(update.last ?? update.price);
    const mark = pickPrice(update.mark);
    const priorClose = pickPrice(update.priorClose);
    const delta = pickPrice(update.delta);
    const gamma = pickPrice(update.gamma);
    const theta = pickPrice(update.theta);
    const vega = pickPrice(update.vega);
    const rho = pickPrice(update.rho);
    const volatility = pickPrice(update.volatility);
    const midFromUpdate = bid !== null && ask !== null ? (bid + ask) / 2 : pickPrice(update.mid);
    const mid =
      midFromUpdate !== null
        ? midFromUpdate
        : existing.bid !== null && existing.ask !== null
          ? (existing.bid + existing.ask) / 2
          : pickPrice(existing.mid);

    const merged = {
      symbol,
      bidSize: pickPrice(update.bidSize) ?? existing.bidSize ?? null,
      askSize: pickPrice(update.askSize) ?? existing.askSize ?? null,
      bidTime: pickPrice(update.bidTime) ?? existing.bidTime ?? null,
      askTime: pickPrice(update.askTime) ?? existing.askTime ?? null,
      bid: bid ?? pickPrice(existing.bid),
      ask: ask ?? pickPrice(existing.ask),
      last: last ?? pickPrice(existing.last),
      mark: mark ?? pickPrice(existing.mark),
      mid,
      priorClose: priorClose ?? pickPrice(existing.priorClose),
      delta: delta ?? pickPrice(existing.delta),
      gamma: gamma ?? pickPrice(existing.gamma),
      theta: theta ?? pickPrice(existing.theta),
      vega: vega ?? pickPrice(existing.vega),
      rho: rho ?? pickPrice(existing.rho),
      volatility: volatility ?? pickPrice(existing.volatility),
      greekTime: pickPrice(update.greekTime) ?? existing.greekTime ?? null,
      bidUpdatedAtMs: bid !== null ? now : existing.bidUpdatedAtMs || null,
      askUpdatedAtMs: ask !== null ? now : existing.askUpdatedAtMs || null,
      priceUpdatedAtMs: (bid !== null || ask !== null || last !== null || mark !== null) ? now : existing.priceUpdatedAtMs || null,
      deltaUpdatedAtMs: delta !== null ? now : existing.deltaUpdatedAtMs || null,
      gammaUpdatedAtMs: gamma !== null ? now : existing.gammaUpdatedAtMs || null,
      thetaUpdatedAtMs: theta !== null ? now : existing.thetaUpdatedAtMs || null,
      vegaUpdatedAtMs: vega !== null ? now : existing.vegaUpdatedAtMs || null,
      greeksUpdatedAtMs: (delta !== null || gamma !== null || theta !== null || vega !== null) ? now : existing.greeksUpdatedAtMs || null,
      updatedAtMs: now,
    };

    const price = merged.mark ?? merged.last ?? merged.mid ?? merged.bid ?? merged.ask;
    if (price !== null) {
      merged.price = Number(price);
      this.quoteMap.set(symbol, merged.price);
      this.lastTickAtMs = now;
      this.emit("tick", { symbol, price: merged.price });
    } else {
      merged.price = pickPrice(existing.price);
      if (delta !== null || gamma !== null || theta !== null || vega !== null || rho !== null || volatility !== null) {
        this.lastTickAtMs = now;
        this.emit("tick", { symbol, price: merged.price, greeksOnly: true });
      }
    }

    this.quoteDetailMap.set(symbol, merged);
  }

  scheduleReconnect() {
    if (this.reconnectTimer || this.closedManually) return;
    this.health = "RECONNECTING";
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      try {
        await this.connect();
      } catch (error) {
        this.logger.warn(`quote stream reconnect failed: ${error instanceof Error ? error.message : String(error)}`);
        this.scheduleReconnect();
      }
    }, Math.min(60000, 1000 * 2 ** Math.min(this.reconnectAttempt++, 6)) * (0.75 + this.random() * 0.5));
    this.reconnectTimer.unref?.();
  }

  close() {
    this.closedManually = true;
    ++this.generation;
    this.health = "DISCONNECTED";
    clearTimeout(this.handshakeTimer);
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
    const details = this.findQuoteDetails(symbol);
    return pickPrice(details?.price);
  }

  findQuoteDetails(symbol) {
    const target = normalizeSymbol(symbol);
    if (!target) return null;
    if (this.quoteDetailMap.has(target)) return this.quoteDetailMap.get(target) || null;

    const targetKey = normalizeSymbolKey(target);
    for (const [candidate, details] of this.quoteDetailMap.entries()) {
      const candidateText = normalizeSymbol(candidate);
      const candidateKey = normalizeSymbolKey(candidateText);
      if (
        candidateText === target ||
        candidateText.startsWith(`${target}:`) ||
        candidateKey === targetKey
      ) {
        return details || null;
      }
    }
    return null;
  }

  getQuoteDetails(symbol) {
    const found = this.findQuoteDetails(symbol);
    return found ? { ...found } : null;
  }

  getQuotesSnapshot(symbols = []) {
    if (!Array.isArray(symbols) || !symbols.length) {
      return [...this.quoteDetailMap.entries()].reduce((acc, [symbol, details]) => {
        acc[symbol] = { ...details };
        return acc;
      }, {});
    }
    return symbols.reduce((acc, symbol) => {
      const found = this.findQuoteDetails(symbol);
      if (found) acc[normalizeSymbol(symbol)] = { ...found };
      return acc;
    }, {});
  }
}
