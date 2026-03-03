import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";

const LEGACY_SHARED_ENV_PATH = String(process.env.TT_LEGACY_SHARED_ENV_PATH || "").trim();

const envState = {
  loaded: false,
  envLoadedFrom: null,
  hosts: {
    TT_BASE_URL: null,
    TT_OAUTH_TOKEN_URL: null,
  },
};

function hostFrom(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  try {
    return new URL(raw).hostname;
  } catch {
    try {
      return new URL(`https://${raw}`).hostname;
    } catch {
      return null;
    }
  }
}

function normalizeUrl(value, fallback) {
  const raw = String(value || fallback || "").trim();
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) return raw;
  return `https://${raw}`;
}

function normalizeUserAgent(value) {
  const raw = String(value || "").trim();
  if (!raw) return "options-portfolio-monitor/1.0";
  const valid = /^[^/\s]+\/[^/\s]+$/.test(raw);
  return valid ? raw : "options-portfolio-monitor/1.0";
}

function normalizeAcceptVersion(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  return /^\d{8}$/.test(raw) ? raw : "";
}

function assertApiHost(name, value) {
  const host = hostFrom(value) || String(value || "").trim();
  const allowed = new Set([
    "api.tastytrade.com",
    "api.cert.tastytrade.com",
    "api.tastyworks.com",
    "api.cert.tastyworks.com",
  ]);

  if (!host || !allowed.has(host)) {
    throw new Error(
      `[TT] Invalid ${name}. Got: "${value}". Expected an API host like "https://api.tastytrade.com" or "api.tastytrade.com".`
    );
  }
  return host;
}

function boolFromEnv(name) {
  return ["1", "true", "yes"].includes(String(process.env[name] || "").trim().toLowerCase());
}

export function loadTastytradeEnv({ silent = false } = {}) {
  if (envState.loaded) return { ...envState };

  const configuredPathRaw = String(process.env.TT_SOURCE_ENV_FILE || "").trim();
  const configuredPath = configuredPathRaw ? path.resolve(configuredPathRaw) : "";
  const defaultPath = path.resolve(process.cwd(), ".env");
  const legacyPath = LEGACY_SHARED_ENV_PATH ? path.resolve(LEGACY_SHARED_ENV_PATH) : "";
  const candidates = [configuredPath, defaultPath, legacyPath].filter(Boolean);

  const found = candidates.find((p) => fs.existsSync(p)) || null;
  if (found) {
    dotenv.config({ path: found, override: true });
    process.env.TT_SOURCE_ENV_FILE = found;
    if (!silent) console.log(`[TT] Env loaded from: ${found}`);
  } else if (!silent) {
    console.warn("[TT] No env file found. Using process.env only.");
  }

  const normalizedBaseUrl = normalizeUrl(process.env.TT_BASE_URL, "https://api.tastytrade.com");
  const normalizedOauthUrl = normalizeUrl(
    process.env.TT_OAUTH_TOKEN_URL,
    "https://api.tastytrade.com/oauth/token"
  );
  const normalizedUserAgent = normalizeUserAgent(process.env.TT_USER_AGENT);
  const normalizedAcceptVersion = normalizeAcceptVersion(process.env.TT_ACCEPT_VERSION);

  // Support legacy/alternate account key from user env.
  if (!String(process.env.TT_ACCOUNT_NUMBER || "").trim() && String(process.env.TT_ACCOUNT || "").trim()) {
    process.env.TT_ACCOUNT_NUMBER = String(process.env.TT_ACCOUNT).trim();
  }

  const baseHost = assertApiHost("TT_BASE_URL", normalizedBaseUrl);
  const oauthHost = assertApiHost("TT_OAUTH_TOKEN_URL", normalizedOauthUrl);

  process.env.TT_BASE_URL = normalizedBaseUrl;
  process.env.TT_OAUTH_TOKEN_URL = normalizedOauthUrl;
  process.env.TT_USER_AGENT = normalizedUserAgent;
  if (normalizedAcceptVersion) {
    process.env.TT_ACCEPT_VERSION = normalizedAcceptVersion;
  }

  envState.loaded = true;
  envState.envLoadedFrom = found;
  envState.hosts = {
    TT_BASE_URL: baseHost,
    TT_OAUTH_TOKEN_URL: oauthHost,
  };

  if (!silent) {
    console.log("[TT] Host check:", {
      TT_BASE_URL: baseHost,
      TT_OAUTH_TOKEN_URL: oauthHost,
      hasAccessToken: Boolean(process.env.TT_ACCESS_TOKEN),
      hasRefreshToken: Boolean(process.env.TT_REFRESH_TOKEN),
      hasUsername: Boolean(process.env.TT_USERNAME),
      hasPassword: Boolean(process.env.TT_PASSWORD),
      legacyLoginEnabled: boolFromEnv("TT_ENABLE_LEGACY_LOGIN"),
      userAgent: normalizedUserAgent,
      acceptVersion: process.env.TT_ACCEPT_VERSION || null,
      hasAccountNumber: Boolean(process.env.TT_ACCOUNT_NUMBER),
    });
  }

  return { ...envState };
}

export function getTastytradeEnvDiagnostics() {
  if (!envState.loaded) loadTastytradeEnv({ silent: true });
  return {
    envLoadedFrom: envState.envLoadedFrom,
    hosts: { ...envState.hosts },
    env: {
      TT_SOURCE_ENV_FILE: process.env.TT_SOURCE_ENV_FILE || null,
      hasAccessToken: Boolean(process.env.TT_ACCESS_TOKEN),
      hasRefreshToken: Boolean(process.env.TT_REFRESH_TOKEN),
      hasUsername: Boolean(process.env.TT_USERNAME),
      hasPassword: Boolean(process.env.TT_PASSWORD),
      legacyLoginEnabled: boolFromEnv("TT_ENABLE_LEGACY_LOGIN"),
      userAgent: process.env.TT_USER_AGENT || null,
      acceptVersion: process.env.TT_ACCEPT_VERSION || null,
      hasAccountNumber: Boolean(process.env.TT_ACCOUNT_NUMBER),
    },
  };
}
