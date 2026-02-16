import fs from "node:fs";
import https from "node:https";
import dns from "node:dns";
import dotenv from "dotenv";

const DEFAULT_SOURCE_ENV_FILE = "/Users/poojanarayanan/Documents/TastyTrade/.env";

function loadCredentials() {
  const sourceEnvFile = process.env.TT_SOURCE_ENV_FILE || DEFAULT_SOURCE_ENV_FILE;
  if (fs.existsSync(sourceEnvFile)) {
    dotenv.config({ path: sourceEnvFile, override: true });
  }

  const required = ["TT_CLIENT_ID", "TT_CLIENT_SECRET", "TT_ACCOUNT_NUMBER"];
  const missing = required.filter((key) => !process.env[key]);
  if (missing.length > 0) {
    throw new Error(`Missing required credentials: ${missing.join(", ")}`);
  }

  return {
    baseUrl: (process.env.TT_BASE_URL || "https://api.tastytrade.com").replace(/\/$/, ""),
    oauthTokenUrl: process.env.TT_OAUTH_TOKEN_URL || "",
    accountNumber: process.env.TT_ACCOUNT_NUMBER,
    clientId: process.env.TT_CLIENT_ID,
    clientSecret: process.env.TT_CLIENT_SECRET,
    refreshToken: process.env.TT_REFRESH_TOKEN || "",
    accessToken: process.env.TT_ACCESS_TOKEN || "",
    username: process.env.TT_USERNAME || process.env.USERNAME || "",
    password: process.env.TT_PASSWORD || process.env.PASSWORD || "",
    requestTimeoutMs: Number(process.env.TT_REQUEST_TIMEOUT_MS || "20000"),
    forceIpv4: !["0", "false", "no"].includes(String(process.env.TT_FORCE_IPV4 || "true").toLowerCase()),
    tlsInsecure: ["1", "true", "yes"].includes(String(process.env.TT_TLS_INSECURE || "").toLowerCase()),
    dnsServers: String(process.env.TT_DNS_SERVERS || "1.1.1.1,8.8.8.8")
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

export class TastytradeClient {
  constructor() {
    this.creds = loadCredentials();
    this.accessToken = this.creds.accessToken || "";
    this.accountNumber = this.creds.accountNumber;
    this.authMode = this.accessToken ? "access_token" : "refresh_token";
    this.requestTimeoutMs = this.creds.requestTimeoutMs;
    this.forceIpv4 = this.creds.forceIpv4;
    this.tlsInsecure = this.creds.tlsInsecure;
    this.resolver = new dns.Resolver();
    if (this.creds.dnsServers.length) {
      this.resolver.setServers(this.creds.dnsServers);
    }
    this.lookup = this.createLookup();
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

        this.resolver.resolve4(hostname, (resolveErr, records) => {
          if (!resolveErr && records?.length) {
            onResolved(null, records, 4);
            return;
          }
          this.resolver.resolve6(hostname, (resolveErr6, records6) => onResolved(resolveErr6, records6, 6));
        });
      });
    };
  }

  async request(url, { method = "GET", headers = {}, body = "" } = {}) {
    const attempts = this.forceIpv4 ? [4, 0] : [0];
    let lastError = "";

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
              headers,
              timeout: this.requestTimeoutMs,
              family,
              servername: u.hostname,
              rejectUnauthorized: !this.tlsInsecure,
              lookup: this.lookup,
            },
            (res) => {
              const chunks = [];
              res.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
              res.on("end", () => {
                resolve({
                  status: res.statusCode || 0,
                  text: Buffer.concat(chunks).toString("utf-8"),
                });
              });
            }
          );

          req.on("timeout", () => req.destroy(new Error("request_timeout")));
          req.on("error", reject);
          if (body) req.write(body);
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
    if (this.accessToken) return this.accessToken;
    let refreshError = "";
    if (this.creds.refreshToken) {
      try {
        const token = await this.authenticateWithRefreshToken();
        this.authMode = "refresh_token";
        return token;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        refreshError = message;
        if (!this.creds.username || !this.creds.password) {
          throw new Error(`OAuth refresh failed (${message}). Check TT_REFRESH_TOKEN / TT_CLIENT_* values.`);
        }
      }
    }

    if (!this.creds.username || !this.creds.password) {
      throw new Error("No TT_ACCESS_TOKEN or TT_REFRESH_TOKEN found, and legacy username/password login is unavailable.");
    }

    try {
      const token = await this.authenticateWithLegacySession();
      this.authMode = "legacy_session";
      return token;
    } catch (legacyError) {
      const legacyMsg = legacyError instanceof Error ? legacyError.message : String(legacyError);
      if (refreshError) {
        throw new Error(`OAuth refresh failed (${refreshError}) and legacy login failed (${legacyMsg}).`);
      }
      throw new Error(`Legacy login failed (${legacyMsg}).`);
    }
  }

  async authenticateWithRefreshToken() {
    const tokenUrls = [
      this.creds.oauthTokenUrl,
      `${this.creds.baseUrl}/oauth/token`,
      "https://api.tastytrade.com/oauth/token",
      "https://api.tastyworks.com/oauth/token",
    ];
    const errors = [];

    for (const tokenUrl of [...new Set(tokenUrls)]) {
      const bodies = [
        new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: this.creds.refreshToken,
          client_secret: this.creds.clientSecret,
        }),
        new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: this.creds.refreshToken,
          client_id: this.creds.clientId,
          client_secret: this.creds.clientSecret,
        }),
        new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: this.creds.refreshToken,
        }),
      ];

      for (const body of bodies) {
        const needsBasicAuth = !String(body).includes("client_secret=");
        const headers = {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
        };
        if (needsBasicAuth) {
          headers.Authorization = `Basic ${Buffer.from(`${this.creds.clientId}:${this.creds.clientSecret}`).toString("base64")}`;
        }
        let resp;
        try {
          resp = await this.request(tokenUrl, {
            method: "POST",
            headers,
            body: String(body),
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
          return this.accessToken;
        }
        errors.push(`${tokenUrl} -> no access_token in response`);
      }
    }

    throw new Error(errors.join(" | "));
  }

  async authenticateWithPasswordGrant() {
    const tokenUrls = [
      this.creds.oauthTokenUrl,
      `${this.creds.baseUrl}/oauth/token`,
      "https://api.tastytrade.com/oauth/token",
      "https://api.tastyworks.com/oauth/token",
    ];
    const errors = [];

    for (const tokenUrl of [...new Set(tokenUrls.filter(Boolean))]) {
      const attempts = [
        {
          body: new URLSearchParams({
            grant_type: "password",
            username: this.creds.username,
            password: this.creds.password,
            client_id: this.creds.clientId,
            client_secret: this.creds.clientSecret,
          }),
          basic: false,
        },
        {
          body: new URLSearchParams({
            grant_type: "password",
            username: this.creds.username,
            password: this.creds.password,
          }),
          basic: true,
        },
      ];

      for (const attempt of attempts) {
        const headers = {
          Accept: "application/json",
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
    return this.accessToken;
  }

  async apiGet(pathname, params = null, allowRetry = true) {
    await this.authenticate();
    const url = new URL(`${this.creds.baseUrl}${pathname}`);
    if (params) {
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
      }
    }

    const resp = await this.request(url.toString(), {
      method: "GET",
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        Accept: "application/json",
      },
    });

    if (resp.status === 401 && allowRetry) {
      this.accessToken = "";
      await this.authenticate();
      return this.apiGet(pathname, params, false);
    }

    if (resp.status >= 400) {
      const text = resp.text;
      throw new Error(`GET ${pathname} failed: ${resp.status} ${text.slice(0, 200)}`);
    }

    try {
      return JSON.parse(resp.text || "{}");
    } catch {
      throw new Error(`GET ${pathname} returned non-JSON response`);
    }
  }

  async apiPost(pathname, payload = null, allowRetry = true) {
    await this.authenticate();
    const url = new URL(`${this.creds.baseUrl}${pathname}`);
    const resp = await this.request(url.toString(), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload || {}),
    });

    if (resp.status === 401 && allowRetry) {
      this.accessToken = "";
      await this.authenticate();
      return this.apiPost(pathname, payload, false);
    }
    if (resp.status >= 400) {
      const text = resp.text;
      throw new Error(`POST ${pathname} failed: ${resp.status} ${text.slice(0, 200)}`);
    }
    try {
      return JSON.parse(resp.text || "{}");
    } catch {
      return {};
    }
  }

  async apiPut(pathname, payload = null, allowRetry = true) {
    await this.authenticate();
    const url = new URL(`${this.creds.baseUrl}${pathname}`);
    const resp = await this.request(url.toString(), {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload || {}),
    });

    if (resp.status === 401 && allowRetry) {
      this.accessToken = "";
      await this.authenticate();
      return this.apiPut(pathname, payload, false);
    }
    if (resp.status >= 400) {
      const text = resp.text;
      throw new Error(`PUT ${pathname} failed: ${resp.status} ${text.slice(0, 200)}`);
    }
    try {
      return JSON.parse(resp.text || "{}");
    } catch {
      return {};
    }
  }

  async apiDelete(pathname, allowRetry = true) {
    await this.authenticate();
    const url = new URL(`${this.creds.baseUrl}${pathname}`);
    const resp = await this.request(url.toString(), {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        Accept: "application/json",
      },
    });
    if (resp.status === 401 && allowRetry) {
      this.accessToken = "";
      await this.authenticate();
      return this.apiDelete(pathname, false);
    }
    if (resp.status >= 400) {
      const text = resp.text;
      throw new Error(`DELETE ${pathname} failed: ${resp.status} ${text.slice(0, 200)}`);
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
    return firstData(payload);
  }

  async getPositions() {
    const accountNumber = await this.resolveAccountNumber();
    const payload = await this.apiGet(`/accounts/${accountNumber}/positions`);
    const data = firstData(payload);
    return Array.isArray(data) ? data : [];
  }

  async getAccountProfile() {
    try {
      const payload = await this.apiGet("/customers/me/accounts");
      const data = firstData(payload);
      if (!Array.isArray(data)) return null;
      return data.find((item) => item?.account?.["account-number"] === this.accountNumber) || null;
    } catch {
      return null;
    }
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

  async getLiveOrders(accountNumberOverride = "") {
    const accountNumber = accountNumberOverride || (await this.resolveAccountNumber());
    const payload = await this.apiGet(`/accounts/${accountNumber}/orders/live`);
    const data = firstData(payload);
    return Array.isArray(data) ? data : data ? [data] : [];
  }

  async getLiveComplexOrders(accountNumberOverride = "") {
    const accountNumber = accountNumberOverride || (await this.resolveAccountNumber());
    const payload = await this.apiGet(`/accounts/${accountNumber}/complex-orders/live`);
    const data = firstData(payload);
    return Array.isArray(data) ? data : data ? [data] : [];
  }

  async dryRunOrder(order) {
    const accountNumber = await this.resolveAccountNumber();
    const payload = await this.apiPost(`/accounts/${accountNumber}/orders/dry-run`, order);
    return firstData(payload);
  }

  async resolveAccountNumber() {
    if (this.accountNumber) {
      try {
        await this.apiGet(`/accounts/${this.accountNumber}/balances`);
        return this.accountNumber;
      } catch {
        // Continue to discover a valid account.
      }
    }

    const payload = await this.apiGet("/customers/me/accounts");
    const data = firstData(payload);
    if (!Array.isArray(data) || !data.length) {
      throw new Error("No accounts were returned by /customers/me/accounts");
    }

    const discovered = data
      .map((item) => item?.account?.["account-number"] || item?.["account-number"])
      .filter(Boolean);

    if (!discovered.length) {
      throw new Error("Could not resolve account number from customer accounts");
    }

    if (!discovered.includes(this.accountNumber)) {
      this.accountNumber = discovered[0];
    }

    return this.accountNumber;
  }
}
