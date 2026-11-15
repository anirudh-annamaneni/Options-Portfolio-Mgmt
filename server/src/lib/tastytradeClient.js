import crypto from "node:crypto";
import https from "node:https";
import dns from "node:dns";
import { loadTastytradeEnv } from "../config/tastytradeEnv.js";

const oauthFlights = new Map();
const oauthCache = new Map();

function envTrim(name, fallback = "") {
  const raw = process.env[name];
  if (raw === undefined || raw === null) return fallback;
  return String(raw).trim();
}

function normalizeTokenValue(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  return text.replace(/^Bearer\s+/i, "").trim();
}

function hasHeader(headers, name) {
  const target = String(name || "").toLowerCase();
  return Object.keys(headers || {}).some((key) => String(key).toLowerCase() === target);
}

function readRequestTimeoutMs() {
  const fromMs = Number(envTrim("TT_REQUEST_TIMEOUT_MS", ""));
  if (Number.isFinite(fromMs) && fromMs > 0) return fromMs;
  const fromSec = Number(envTrim("TT_REQUEST_TIMEOUT_SEC", ""));
  if (Number.isFinite(fromSec) && fromSec > 0) return fromSec * 1000;
  return 20000;
}

function loadCredentials() {
  loadTastytradeEnv({ silent: true });

  const required = ["TT_ACCOUNT_NUMBER"];
  const missing = required.filter((key) => !process.env[key]);
  if (missing.length > 0) {
    throw new Error(`Missing required credentials: ${missing.join(", ")}`);
  }

  return {
    baseUrl: (envTrim("TT_BASE_URL", "https://api.tastytrade.com") || "https://api.tastytrade.com").replace(/\/$/, ""),
    oauthTokenUrl: envTrim("TT_OAUTH_TOKEN_URL", ""),
    accountNumber: envTrim("TT_ACCOUNT_NUMBER", ""),
    clientId: envTrim("TT_CLIENT_ID", ""),
    clientSecret: envTrim("TT_CLIENT_SECRET", ""),
    refreshToken: normalizeTokenValue(envTrim("TT_REFRESH_TOKEN", "")),
    accessToken: normalizeTokenValue(envTrim("TT_ACCESS_TOKEN", "")),
    username: envTrim("TT_USERNAME", envTrim("USERNAME", "")),
    password: envTrim("TT_PASSWORD", envTrim("PASSWORD", "")),
    legacyLoginEnabled: ["1", "true", "yes"].includes(envTrim("TT_ENABLE_LEGACY_LOGIN", "").toLowerCase()),
    userAgent: envTrim("TT_USER_AGENT", "options-portfolio-monitor/1.0"),
    acceptVersion: envTrim("TT_ACCEPT_VERSION", ""),
    requestTimeoutMs: readRequestTimeoutMs(),
    forceIpv4: !["0", "false", "no"].includes(String(process.env.TT_FORCE_IPV4 || "true").toLowerCase()),
    tlsInsecure: ["1", "true", "yes"].includes(String(process.env.TT_TLS_INSECURE || "").toLowerCase()),
    customDnsLookup: ["1", "true", "yes"].includes(String(process.env.TT_CUSTOM_DNS_LOOKUP || "").toLowerCase()),
    dnsServers: String(process.env.TT_DNS_SERVERS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  };
}

function firstData(payload) {
  const data = payload?.data;
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.items)) return data.items;
  return data || payload || {};
}

function parseBool(value) {
  if (typeof value === "boolean") return value;
  const text = String(value || "").trim().toLowerCase();
  if (["true", "1", "yes", "y"].includes(text)) return true;
  if (["false", "0", "no", "n"].includes(text)) return false;
  return false;
}

function parseNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : NaN;
}

function accountNumberFromEntry(entry) {
  if (!entry || typeof entry !== "object") return "";
  const acct = entry.account && typeof entry.account === "object" ? entry.account : entry;
  return String(acct["account-number"] || acct.account_number || "").trim();
}

function authorityFromEntry(entry) {
  if (!entry || typeof entry !== "object") return "";
  const acct = entry.account && typeof entry.account === "object" ? entry.account : entry;
  return String(
    entry["authority-level"] ||
      entry.authority_level ||
      acct["authority-level"] ||
      acct.authority_level ||
      ""
  )
    .trim()
    .toLowerCase();
}

function isClosedAccount(entry) {
  if (!entry || typeof entry !== "object") return false;
  const acct = entry.account && typeof entry.account === "object" ? entry.account : entry;
  return parseBool(acct["is-closed"] ?? acct.is_closed ?? entry["is-closed"] ?? entry.is_closed);
}

function authorityRank(level) {
  switch (String(level || "").toLowerCase()) {
    case "owner":
      return 1;
    case "trade-only":
      return 2;
    case "read-only":
      return 3;
    default:
      return 99;
  }
}

export class TastytradeClient {
  constructor() {
    this.creds = loadCredentials();
    this.accessToken = this.creds.accessToken || "";
    this.accountNumber = this.creds.accountNumber;
    this.authMode = this.accessToken ? "access_token" : "refresh_token";
    this.requestTimeoutMs = this.creds.requestTimeoutMs;
    this.forceIpv4 = this.creds.forceIpv4;
    this.tlsInsecure = this.creds.tlsInsecure;
    this.resolver = null;
    this.lookup = undefined;
    if (this.creds.customDnsLookup) {
      this.resolver = new dns.Resolver();
      if (this.creds.dnsServers.length) {
        this.resolver.setServers(this.creds.dnsServers);
      }
      this.lookup = this.createLookup();
    }
    this.accountResolution = null;
  }

  createLookup() {
    return (hostname, options, callback) => {
      const family = typeof options === "object" && options?.family ? options.family : 0;
      dns.lookup(hostname, { family, all: false }, (err, address, resolvedFamily) => {
        if (!err && address) {
          callback(null, address, resolvedFamily || family || 4);
          return;
        }

        const onResolved = (resolveErr, records, forcedFamily) => {
          if (!resolveErr && Array.isArray(records) && records.length > 0) {
            callback(null, records[0], forcedFamily);
            return;
          }
          callback(err || resolveErr || new Error(`dns_lookup_failed ${hostname}`));
        };

        if (family === 6) {
          this.resolver.resolve6(hostname, (resolveErr, records) => onResolved(resolveErr, records, 6));
          return;
        }

        this.resolver?.resolve4(hostname, (resolveErr, records) => {
          if (!resolveErr && records?.length) {
            onResolved(null, records, 4);
            return;
          }
          this.resolver?.resolve6(hostname, (resolveErr6, records6) => onResolved(resolveErr6, records6, 6));
        });
      });
    };
  }

  async request(url, options = {}) {
    const method = options.method || 'GET';
    const safe = method === 'GET' || (method === 'POST' && new URL(url).pathname.endsWith('/dry-run'));
    for (let attempt=0; ; attempt++) {
      try {
        const response = await this.requestOnce(url, options);
        if (!safe || attempt >= 2 || (response.status !== 429 && response.status < 500)) return response;
      } catch(error) { if (!safe || attempt >= 2) throw error; }
      await new Promise(resolve => setTimeout(resolve, Math.min(4000, 500*2**attempt)*(0.75+Math.random()*0.5)));
    }
  }

  async requestOnce(url, { method = "GET", headers = {}, body = "" } = {}) {
    const attempts = this.forceIpv4 ? [4, 0] : [0];
    let lastError = "";
    const normalizedBody = typeof body === "string" ? body : String(body || "");
    const baseHeaders = { ...headers };
    if (!hasHeader(baseHeaders, "User-Agent")) {
      baseHeaders["User-Agent"] = this.creds.userAgent;
    }
    if (normalizedBody && !Object.keys(baseHeaders).some((k) => k.toLowerCase() === "content-length")) {
      baseHeaders["Content-Length"] = Buffer.byteLength(normalizedBody).toString();
    }

    for (const family of attempts) {
      try {
        const result = await new Promise((resolve, reject) => {
          const u = new URL(url);
          const req = https.request(
            {
              protocol: u.protocol,
              hostname: u.hostname,
              port: u.port || 443,
              path: `${u.pathname}${u.search}`,
              method,
              headers: baseHeaders,
              timeout: this.requestTimeoutMs,
              family,
              servername: u.hostname,
              rejectUnauthorized: !this.tlsInsecure,
              ...(this.lookup ? { lookup: this.lookup } : {}),
            },
            (res) => {
              const chunks = [];
              res.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
              res.on("end", () => {
                resolve({
                  status: res.statusCode || 0,
                  contentType: String(res.headers["content-type"] || "").toLowerCase(),
                  text: Buffer.concat(chunks).toString("utf-8"),
                });
              });
            }
          );

          req.on("timeout", () => req.destroy(new Error("request_timeout")));
          req.on("error", reject);
          if (normalizedBody) req.write(normalizedBody);
          req.end();
        });
        return result;
      } catch (error) {
        const msg = error instanceof Error ? `${error.name}:${error.message}` : String(error);
        lastError = `${url} -> network error (family=${family || "auto"}): ${msg}`;
      }
    }

    throw new Error(lastError || `${url} -> network error`);
  }

  async authenticate() {
    if (this.accessToken && (!this.tokenExpiresAt || Date.now() < this.tokenExpiresAt)) return this.accessToken;
    const key=crypto.createHash('sha256').update([this.creds.baseUrl,this.creds.clientId,this.creds.clientSecret,this.creds.refreshToken].join('|')).digest('hex');
    this.oauthCacheKey=key;
    const cached=oauthCache.get(key);
    if(cached && Date.now()<cached.expiresAt) { this.accessToken=cached.token;this.tokenExpiresAt=cached.expiresAt;return cached.token; }
    if (!oauthFlights.has(key)) oauthFlights.set(key,this.authenticateOnce().finally(()=>oauthFlights.delete(key)));
    const token=await oauthFlights.get(key);
    this.accessToken=token; this.tokenExpiresAt=Date.now()+12*60000;
    oauthCache.set(key,{token,expiresAt:this.tokenExpiresAt});
    return token;
  }

  async authenticateOnce() {
    if (!this.creds.refreshToken) throw new Error('OAuth credentials required: configure TT_REFRESH_TOKEN and TT_CLIENT_SECRET, or a current TT_ACCESS_TOKEN.');
    const token=await this.authenticateWithRefreshToken();
    this.authMode='refresh_token';
    return token;
  }

  async authenticateWithRefreshToken() {
    const tokenUrls = this.oauthTokenUrls();
    const errors = [];
    const hasSecret = Boolean(this.creds.clientSecret);
    const hasClientPair = Boolean(this.creds.clientId && this.creds.clientSecret);

    if (!this.creds.refreshToken) {
      throw new Error("TT_REFRESH_TOKEN is missing");
    }
    if (!hasSecret && !hasClientPair) {
      throw new Error("TT_REFRESH_TOKEN provided without TT_CLIENT_SECRET");
    }

    for (const tokenUrl of tokenUrls) {
      const attempts = [];
      if (hasSecret) {
        const body = new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: this.creds.refreshToken,
          client_secret: this.creds.clientSecret,
        });
        if (this.creds.clientId) body.set("client_id", this.creds.clientId);
        attempts.push({ body, basic: false });
      }
      if (hasClientPair) {
        attempts.push({
          body: new URLSearchParams({
            grant_type: "refresh_token",
            refresh_token: this.creds.refreshToken,
          }),
          basic: true,
        });
      }

      for (const attempt of attempts) {
        const headers = {
          Accept: "application/json",
          "User-Agent": "options-portfolio-monitor/1.0",
          "Content-Type": "application/x-www-form-urlencoded",
        };
        if (attempt.basic) {
          headers.Authorization = `Basic ${Buffer.from(`${this.creds.clientId}:${this.creds.clientSecret}`).toString("base64")}`;
        }
        let resp;
        try {
          resp = await this.request(tokenUrl, {
            method: "POST",
            headers,
            body: String(attempt.body),
          });
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          errors.push(`${tokenUrl} -> network error: ${msg}`);
          continue;
        }

        if (resp.status >= 400) {
          const text = resp.text;
          errors.push(`${tokenUrl} -> ${resp.status} ${text.slice(0, 180)}`);
          continue;
        }
        let json = {};
        try {
          json = JSON.parse(resp.text || "{}");
        } catch {
          json = {};
        }
        if (json?.access_token) {
          this.accessToken = json.access_token;
          this.authMode = "oauth_refresh_token";
          return this.accessToken;
        }
        errors.push(`${tokenUrl} -> no access_token in response`);
      }
    }

    throw new Error(errors.join(" | "));
  }

  async authenticateWithPasswordGrant() {
    const tokenUrls = this.oauthTokenUrls();
    const errors = [];

    for (const tokenUrl of tokenUrls) {
      const attempts = [
        ...(this.creds.clientSecret
          ? [
              {
                body: new URLSearchParams({
                  grant_type: "password",
                  username: this.creds.username,
                  password: this.creds.password,
                  ...(this.creds.clientId ? { client_id: this.creds.clientId } : {}),
                  client_secret: this.creds.clientSecret,
                }),
                basic: false,
              },
            ]
          : []),
        ...(this.creds.clientId && this.creds.clientSecret
          ? [
              {
                body: new URLSearchParams({
                  grant_type: "password",
                  username: this.creds.username,
                  password: this.creds.password,
                }),
                basic: true,
              },
            ]
          : []),
      ];

      if (!attempts.length) {
        continue;
      }

      for (const attempt of attempts) {
        const headers = {
          Accept: "application/json",
          "User-Agent": "options-portfolio-monitor/1.0",
          "Content-Type": "application/x-www-form-urlencoded",
        };
        if (attempt.basic) {
          headers.Authorization = `Basic ${Buffer.from(`${this.creds.clientId}:${this.creds.clientSecret}`).toString("base64")}`;
        }

        let resp;
        try {
          resp = await this.request(tokenUrl, {
            method: "POST",
            headers,
            body: String(attempt.body),
          });
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          errors.push(`${tokenUrl} -> network error: ${msg}`);
          continue;
        }

        if (resp.status >= 400) {
          const text = resp.text;
          errors.push(`${tokenUrl} -> ${resp.status} ${text.slice(0, 180)}`);
          continue;
        }
        let json = {};
        try {
          json = JSON.parse(resp.text || "{}");
        } catch {
          json = {};
        }
        if (json?.access_token) {
          this.accessToken = json.access_token;
          this.authMode = "oauth_password_grant";
          return this.accessToken;
        }
        errors.push(`${tokenUrl} -> no access_token in response`);
      }
    }

    throw new Error(`password_grant_failed ${errors.join(" | ")}`);
  }

  async authenticateWithLegacySession() {
    const sessionUrl = `${this.creds.baseUrl}/sessions`;
    let resp;
    try {
      resp = await this.request(sessionUrl, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          login: this.creds.username,
          password: this.creds.password,
          "remember-me": true,
        }),
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new Error(`legacy_session_network_error ${msg}`);
    }

    if (resp.status >= 400) {
      const text = resp.text;
      if (text.includes("missing_request_token")) {
        return this.authenticateWithPasswordGrant();
      }
      throw new Error(`legacy_session_failed ${resp.status} ${text.slice(0, 180)}`);
    }

    let json = {};
    try {
      json = JSON.parse(resp.text || "{}");
    } catch {
      json = {};
    }
    const token = json?.data?.["session-token"] || "";
    if (!token) {
      throw new Error("legacy_session_failed: no session token");
    }
    this.accessToken = token;
    this.authMode = "legacy_session";
    return this.accessToken;
  }

  oauthTokenUrls() {
    const candidates = [
      this.creds.oauthTokenUrl,
      `${this.creds.baseUrl}/oauth/token`,
      "https://api.tastytrade.com/oauth/token",
      "https://api.tastyworks.com/oauth/token",
    ];
    const out = [];
    for (const candidate of candidates) {
      const text = String(candidate || "").trim();
      if (!text) continue;
      try {
        const parsed = new URL(text);
        if (parsed.protocol !== "https:") continue;
        out.push(parsed.toString().replace(/\/$/, ""));
      } catch {
        // ignore invalid configured URLs
      }
    }
    return [...new Set(out)];
  }

  authHeaderValue() {
    if (!this.accessToken) return "";
    return `Bearer ${this.accessToken}`;
  }

  assertBearerToken() {
    if (!this.accessToken || typeof this.accessToken !== "string" || this.accessToken.length < 20) {
      throw new Error("[TT] Missing or invalid access token. Cannot call API.");
    }
  }

  async apiGet(pathname, params = null, allowRetry = true) {
    await this.authenticate();
    this.assertBearerToken();
    const url = new URL(`${this.creds.baseUrl}${pathname}`);
    if (params) {
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
      }
    }

    const resp = await this.request(url.toString(), {
      method: "GET",
      headers: {
        Authorization: this.authHeaderValue(),
        Accept: "application/json",
        ...((pathname.includes("/orders") || pathname.includes("/complex-orders")) ? { "Accept-Version": this.creds.acceptVersion || "20261012" } : this.creds.acceptVersion ? { "Accept-Version": this.creds.acceptVersion } : {}),
      },
    });

    if (resp.status === 401 && resp.contentType.includes("text/html")) {
      throw new Error("[TT] 401 returned HTML. Likely wrong TT_BASE_URL or proxy routing.");
    }
    if (resp.status === 401 && allowRetry) {
      oauthCache.delete(this.oauthCacheKey);
      this.accessToken = "";
      await this.authenticate();
      return this.apiGet(pathname, params, false);
    }

    if (resp.status >= 400) {
      const text = resp.text;
      throw new Error(
        `[TT] Request failed ${resp.status} ${url.toString()} content-type=${resp.contentType || "unknown"} body=${text.slice(0, 240)}`
      );
    }

    try {
      return JSON.parse(resp.text || "{}");
    } catch {
      throw new Error(`GET ${pathname} returned non-JSON response`);
    }
  }

  async apiPost(pathname, payload = null, allowRetry = true) {
    await this.authenticate();
    this.assertBearerToken();
    const url = new URL(`${this.creds.baseUrl}${pathname}`);
    const resp = await this.request(url.toString(), {
      method: "POST",
      headers: {
        Authorization: this.authHeaderValue(),
        Accept: "application/json",
        "Content-Type": "application/json",
        ...(this.creds.acceptVersion ? { "Accept-Version": this.creds.acceptVersion } : {}),
      },
      body: JSON.stringify(payload || {}),
    });

    if (resp.status === 401 && resp.contentType.includes("text/html")) {
      throw new Error("[TT] 401 returned HTML. Likely wrong TT_BASE_URL or proxy routing.");
    }
    if (resp.status === 401 && allowRetry) {
      oauthCache.delete(this.oauthCacheKey);
      this.accessToken = "";
      await this.authenticate();
      return this.apiPost(pathname, payload, false);
    }
    if (resp.status >= 400) {
      const text = resp.text;
      throw new Error(
        `[TT] Request failed ${resp.status} ${url.toString()} content-type=${resp.contentType || "unknown"} body=${text.slice(0, 240)}`
      );
    }
    try {
      return JSON.parse(resp.text || "{}");
    } catch {
      return {};
    }
  }

  async apiPut(pathname, payload = null, allowRetry = true) {
    await this.authenticate();
    this.assertBearerToken();
    const url = new URL(`${this.creds.baseUrl}${pathname}`);
    const resp = await this.request(url.toString(), {
      method: "PUT",
      headers: {
        Authorization: this.authHeaderValue(),
        Accept: "application/json",
        "Content-Type": "application/json",
        ...(this.creds.acceptVersion ? { "Accept-Version": this.creds.acceptVersion } : {}),
      },
      body: JSON.stringify(payload || {}),
    });

    if (resp.status === 401 && resp.contentType.includes("text/html")) {
      throw new Error("[TT] 401 returned HTML. Likely wrong TT_BASE_URL or proxy routing.");
    }
    if (resp.status === 401 && allowRetry) {
      oauthCache.delete(this.oauthCacheKey);
      this.accessToken = "";
      await this.authenticate();
      return this.apiPut(pathname, payload, false);
    }
    if (resp.status >= 400) {
      const text = resp.text;
      throw new Error(
        `[TT] Request failed ${resp.status} ${url.toString()} content-type=${resp.contentType || "unknown"} body=${text.slice(0, 240)}`
      );
    }
    try {
      return JSON.parse(resp.text || "{}");
    } catch {
      return {};
    }
  }

  async apiDelete(pathname, allowRetry = true) {
    await this.authenticate();
    this.assertBearerToken();
    const url = new URL(`${this.creds.baseUrl}${pathname}`);
    const resp = await this.request(url.toString(), {
      method: "DELETE",
      headers: {
        Authorization: this.authHeaderValue(),
        Accept: "application/json",
        ...(this.creds.acceptVersion ? { "Accept-Version": this.creds.acceptVersion } : {}),
      },
    });
    if (resp.status === 401 && resp.contentType.includes("text/html")) {
      throw new Error("[TT] 401 returned HTML. Likely wrong TT_BASE_URL or proxy routing.");
    }
    if (resp.status === 401 && allowRetry) {
      oauthCache.delete(this.oauthCacheKey);
      this.accessToken = "";
      await this.authenticate();
      return this.apiDelete(pathname, false);
    }
    if (resp.status >= 400) {
      const text = resp.text;
      throw new Error(
        `[TT] Request failed ${resp.status} ${url.toString()} content-type=${resp.contentType || "unknown"} body=${text.slice(0, 240)}`
      );
    }
    try {
      return JSON.parse(resp.text || "{}");
    } catch {
      return {};
    }
  }

  async getBalances() {
    const accountNumber = await this.resolveAccountNumber();
    const payload = await this.apiGet(`/accounts/${accountNumber}/balances`);
    const balances=firstData(payload);
    if (balances == null || balances["net-liquidating-value"] == null || !Number.isFinite(Number(balances["net-liquidating-value"]))) throw new Error("Invalid broker balance schema");
    return balances;
  }

  async getPositions() {
    const accountNumber = await this.resolveAccountNumber();
    const payload = await this.apiGet(`/accounts/${accountNumber}/positions`);
    const data = firstData(payload);
    if (!Array.isArray(data)) throw new Error("Invalid broker positions schema");
    const rows = data;
    return rows.filter((row) => {
      const direction = String(row?.["quantity-direction"] || row?.quantity_direction || "").toLowerCase();
      if (direction === "zero") return false;
      const qty = parseNumber(row?.quantity);
      if (Number.isFinite(qty) && qty === 0) return false;
      return true;
    });
  }

  async getTradeHistory(accountNumber = "", { symbol = "", startDate = "", endDate = "" } = {}) {
    const resolvedAccount = accountNumber || await this.resolveAccountNumber();
    const params = new URLSearchParams();
    if (symbol) params.set("underlying-symbol", symbol);
    if (startDate) params.set("start-date", startDate);
    if (endDate) params.set("end-date", endDate);
    const items = [];
    const seen = new Set();
    for (let page = 0; page < 10000; page += 1) {
      params.set("page-offset", String(page));
      params.set("per-page", "250");
      const payload = await this.apiGet(`/accounts/${resolvedAccount}/transactions?${params.toString()}`);
      const rows = payload?.data?.items;
      if (!Array.isArray(rows)) throw new Error("Invalid transaction page schema");
      let added = 0;
      for (const row of rows) {
        if (row.id === undefined || row.id === null) throw new Error("Transaction missing id");
        if (!seen.has(String(row.id))) { seen.add(String(row.id)); items.push(row); added += 1; }
      }
      const pagination = payload.pagination;
      if (!pagination) {
        if (rows.length >= 250) throw new Error("Full transaction page missing pagination metadata");
        return items;
      }
      const totalPages = Number(pagination["total-pages"]);
      if (!Number.isFinite(totalPages)) throw new Error("Invalid transaction pagination");
      if (page + 1 >= totalPages) return items;
      if (!added) throw new Error("Transaction pagination did not advance");
    }
    throw new Error("Transaction pagination exceeded safety limit");
  }

  async getAccountProfile() {
    try {
      const accountNumber = await this.resolveAccountNumber();
      const accounts = await this.getCustomerAccounts();
      return accounts.find((item) => accountNumberFromEntry(item) === accountNumber) || null;
    } catch {
      return null;
    }
  }

  async getCustomerAccounts() {
    const payload = await this.apiGet("/customers/me/accounts");
    const data = firstData(payload);
    return Array.isArray(data) ? data : [];
  }

  async getApiQuoteToken() {
    const payload = await this.apiGet("/api-quote-tokens");
    return firstData(payload);
  }

  async getMarketMetrics(symbols = []) {
    const normalized = [...new Set((symbols || []).filter(Boolean).map((s) => String(s).toUpperCase()))];
    if (!normalized.length) return [];
    try {
      const payload = await this.apiGet("/market-metrics", { symbols: normalized.join(",") });
      const data = firstData(payload);
      return Array.isArray(data) ? data : data ? [data] : [];
    } catch {
      const rows = [];
      for (const symbol of normalized) {
        try {
          const payload = await this.apiGet("/market-metrics", { symbol });
          const data = firstData(payload);
          if (Array.isArray(data)) rows.push(...data);
          else if (data) rows.push(data);
        } catch {
          // ignore symbol-level miss
        }
      }
      return rows;
    }
  }

  async getEarningsReports(symbol) {
    if (!symbol) return [];
    const payload = await this.apiGet(`/market-metrics/historic-corporate-events/earnings-reports/${encodeURIComponent(symbol)}`);
    const data = firstData(payload);
    return Array.isArray(data) ? data : data ? [data] : [];
  }

  async getDividends(symbol) {
    if (!symbol) return [];
    const payload = await this.apiGet(`/market-metrics/historic-corporate-events/dividends/${encodeURIComponent(symbol)}`);
    const data = firstData(payload);
    return Array.isArray(data) ? data : data ? [data] : [];
  }

  async getCurrentEquitySession() {
    const payload = await this.apiGet("/market-time/equities/sessions/current");
    return firstData(payload);
  }

  async getNextEquitySession() {
    const payload = await this.apiGet("/market-time/equities/sessions/next");
    return firstData(payload);
  }

  async getPreviousEquitySession(date = null) {
    const params = {};
    if (date) params.date = date;
    const payload = await this.apiGet("/market-time/equities/sessions/previous", params);
    return firstData(payload);
  }

  async getEquitySessions({ fromDate, toDate } = {}) {
    if (!toDate) return [];
    const payload = await this.apiGet("/market-time/sessions", {
      "instrument-collection": "Equity",
      "from-date": fromDate,
      "to-date": toDate,
    });
    const data = firstData(payload);
    return Array.isArray(data) ? data : data ? [data] : [];
  }

  async getEquityHolidays() {
    const payload = await this.apiGet("/market-time/equities/holidays");
    const data = firstData(payload);
    return Array.isArray(data) ? data : data ? [data] : [];
  }

  async getMarginRequirementsReport() {
    const accountNumber = await this.resolveAccountNumber();
    const payload = await this.apiGet(`/margin/accounts/${accountNumber}/requirements`);
    return firstData(payload);
  }

  async getTradingStatus() {
    const accountNumber = await this.resolveAccountNumber();
    const payload = await this.apiGet(`/accounts/${accountNumber}/trading-status`);
    return firstData(payload);
  }

  async dryRunMargin(order) {
    const accountNumber = await this.resolveAccountNumber();
    const payload = await this.apiPost(`/margin/accounts/${accountNumber}/dry-run`, order);
    return firstData(payload);
  }

  async getEffectiveMarginRequirement(underlyingSymbol) {
    const accountNumber = await this.resolveAccountNumber();
    const payload = await this.apiGet(`/accounts/${accountNumber}/margin-requirements/${encodeURIComponent(underlyingSymbol)}/effective`);
    return firstData(payload);
  }

  async getWatchlists() {
    const payload = await this.apiGet("/watchlists");
    const data = firstData(payload);
    return Array.isArray(data) ? data : data ? [data] : [];
  }

  async getPublicWatchlists() {
    const payload = await this.apiGet("/public-watchlists");
    const data = firstData(payload);
    return Array.isArray(data) ? data : data ? [data] : [];
  }

  async createWatchlist(body) {
    const payload = await this.apiPost("/watchlists", body);
    return firstData(payload);
  }

  async updateWatchlist(name, body) {
    const payload = await this.apiPut(`/watchlists/${encodeURIComponent(name)}`, body);
    return firstData(payload);
  }

  async getQuoteAlerts() {
    const payload = await this.apiGet("/quote-alerts");
    const data = firstData(payload);
    return Array.isArray(data) ? data : data ? [data] : [];
  }

  async createQuoteAlert(body) {
    const payload = await this.apiPost("/quote-alerts", body);
    return firstData(payload);
  }

  async deleteQuoteAlert(alertExternalId) {
    const payload = await this.apiDelete(`/quote-alerts/${encodeURIComponent(alertExternalId)}`);
    return firstData(payload);
  }

  async getAllPages(pathname, params = {}) {
    const rows=[]; const seen=new Set();
    for(let page=0;page<10000;page++) {
      const payload=await this.apiGet(pathname,{...params,'page-offset':page,'per-page':200});
      if(!Array.isArray(payload?.data?.items))throw new Error('Invalid paginated response schema');
      let added=0;
      for(const row of payload.data.items) {
        if(row.id == null)throw new Error('Paginated item missing id');
        if(!seen.has(String(row.id))) { seen.add(String(row.id));rows.push(row);added++; }
      }
      const count=Number(payload.pagination?.['total-pages']);
      if(!payload.pagination) {
        if(payload.data.items.length>=200)throw new Error('Full page missing pagination');
        return rows;
      }
      if(!Number.isFinite(count))throw new Error('Invalid pagination metadata');
      if(page+1>=count)return rows;
      if(!added)throw new Error('Pagination did not advance');
    }
    throw new Error('Pagination safety limit exceeded');
  }

  async getLiveOrders(accountNumberOverride = "") {
    const accountNumber=accountNumberOverride || await this.resolveAccountNumber();
    return this.getAllPages(`/accounts/${accountNumber}/orders/live`);
  }

  async getLiveComplexOrders(accountNumberOverride = "") {
    const accountNumber=accountNumberOverride || await this.resolveAccountNumber();
    return this.getAllPages(`/accounts/${accountNumber}/complex-orders/live`);
  }

  async dryRunOrder(order) {
    const accountNumber = await this.resolveAccountNumber();
    const payload = await this.apiPost(`/accounts/${accountNumber}/orders/dry-run`, order);
    return firstData(payload);
  }

  async resolveAccountNumber() {
    if (this.accountResolution?.selectedAccountNumber) {
      this.accountNumber = this.accountResolution.selectedAccountNumber;
      return this.accountNumber;
    }

    const configured = String(this.accountNumber || "").trim();
    const data = await this.getCustomerAccounts();
    if (!Array.isArray(data) || data.length === 0) {
      throw new Error("No accounts were returned by /customers/me/accounts");
    }

    const normalized = data
      .map((item) => ({
        raw: item,
        accountNumber: accountNumberFromEntry(item),
        authorityLevel: authorityFromEntry(item),
        isClosed: isClosedAccount(item),
      }))
      .filter((row) => row.accountNumber);

    if (!normalized.length) {
      throw new Error("Could not resolve account number from customer accounts");
    }

    const configuredAny = configured ? normalized.find((row) => row.accountNumber === configured) || null : null;
    const configuredOpen = configured
      ? normalized.find((row) => row.accountNumber === configured && !row.isClosed) || null
      : null;

    const openAccounts = normalized.filter((row) => !row.isClosed);
    const pool = openAccounts.length ? openAccounts : normalized;
    const selectedFromRank = [...pool].sort((a, b) => {
      const rankDiff = authorityRank(a.authorityLevel) - authorityRank(b.authorityLevel);
      if (rankDiff) return rankDiff;
      return a.accountNumber.localeCompare(b.accountNumber);
    })[0];

    const selected = configuredOpen || selectedFromRank;
    if (!selected?.accountNumber) {
      throw new Error("Could not resolve an eligible account number");
    }

    this.accountNumber = selected.accountNumber;
    const warning =
      configured && configured !== selected.accountNumber
        ? configuredAny
          ? `Configured account ${configured} is closed/unavailable. Using ${selected.accountNumber}.`
          : `Configured account ${configured} not found. Using ${selected.accountNumber}.`
        : null;
    this.accountResolution = {
      configuredAccountNumber: configured || null,
      configuredFound: Boolean(configuredAny),
      configuredOpen: Boolean(configuredOpen),
      selectedAccountNumber: selected.accountNumber,
      selectedAuthorityLevel: selected.authorityLevel || null,
      selectedIsClosed: Boolean(selected.isClosed),
      warning,
    };
    return this.accountNumber;
  }

  getAccountResolution() {
    return this.accountResolution;
  }
}
