import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_ROOT = path.resolve(__dirname, "..", "..");
const REPO_ROOT = path.resolve(SERVER_ROOT, "..");

const defaultLegacyPath = process.env.HOME
  ? path.resolve(process.env.HOME, "Documents", "TastyTrade", ".env")
  : "";
const LEGACY_SHARED_ENV_PATH = String(process.env.TT_LEGACY_SHARED_ENV_PATH || defaultLegacyPath || "").trim();

const envState = {
  loaded: false,
  envLoadedFrom: null,
  hosts: {
    TT_BASE_URL: null,
    TT_OAUTH_TOKEN_URL: null,
  },
};

function hasValue(name) {
  return String(process.env[name] || "").trim().length > 0;
}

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

function parseEnvFile(filePath) {
  try {
    const raw = fs.readFileSync(filePath, "utf-8");
    return dotenv.parse(raw);
  } catch {
    return null;
  }
}

function authPresenceScore(parsed = {}) {
  const keys = [
    "TT_ACCESS_TOKEN",
    "TT_REFRESH_TOKEN",
    "TT_USERNAME",
    "TT_PASSWORD",
    "TASTYTRADE_ACCESS_TOKEN",
    "TASTYTRADE_REFRESH_TOKEN",
    "TASTYTRADE_USERNAME",
    "TASTYTRADE_PASSWORD",
    "TASTYWORKS_ACCESS_TOKEN",
    "TASTYWORKS_REFRESH_TOKEN",
    "TASTYWORKS_USERNAME",
    "TASTYWORKS_PASSWORD",
  ];
  return keys.reduce((score, key) => {
    const value = String(parsed[key] || "").trim();
    return score + (value ? 1 : 0);
  }, 0);
}

function applyParsedEnv(parsed = {}) {
  for (const [key, rawValue] of Object.entries(parsed)) {
    const value = String(rawValue ?? "");
    const trimmed = value.trim();
    if (!trimmed) continue;
    process.env[key] = value;
  }
}

function adoptEnvAlias(target, aliases = []) {
  if (hasValue(target)) return;
  for (const alias of aliases) {
    if (hasValue(alias)) {
      process.env[target] = String(process.env[alias]).trim();
      return;
    }
  }
}

export function loadTastytradeEnv({ silent = false } = {}) {
  if (envState.loaded) return { ...envState };

  const configuredPathRaw = String(process.env.TT_SOURCE_ENV_FILE || "").trim();
  const configuredPath = configuredPathRaw ? path.resolve(configuredPathRaw) : "";

  const candidates = [
    configuredPath,
    path.resolve(process.cwd(), ".env.local"),
    path.resolve(process.cwd(), ".env"),
    path.resolve(process.cwd(), ".env.credentials"),
    path.resolve(process.cwd(), ".env.secrets"),
    path.resolve(SERVER_ROOT, ".env.local"),
    path.resolve(SERVER_ROOT, ".env"),
    path.resolve(SERVER_ROOT, ".env.credentials"),
    path.resolve(SERVER_ROOT, ".env.secrets"),
    path.resolve(REPO_ROOT, ".env.local"),
    path.resolve(REPO_ROOT, ".env"),
    path.resolve(REPO_ROOT, ".env.credentials"),
    path.resolve(REPO_ROOT, ".env.secrets"),
    LEGACY_SHARED_ENV_PATH,
  ]
    .filter(Boolean)
    .filter((value, index, array) => array.indexOf(value) === index);

  const existing = candidates.filter((p) => fs.existsSync(p));
  const parsedCandidates = existing
    .map((filePath, index) => ({
      filePath,
      index,
      parsed: parseEnvFile(filePath),
    }))
    .filter((item) => item.parsed && Object.keys(item.parsed).length > 0);

  const picked =
    parsedCandidates
      .sort((a, b) => {
        const scoreDiff = authPresenceScore(b.parsed) - authPresenceScore(a.parsed);
        if (scoreDiff) return scoreDiff;
        return a.index - b.index;
      })[0] || null;
  const found = picked?.filePath || existing[0] || null;

  if (found) {
    if (picked?.parsed) applyParsedEnv(picked.parsed);
    else dotenv.config({ path: found, override: false });
    process.env.TT_SOURCE_ENV_FILE = found;
    if (!silent) console.log(`[TT] Env loaded from: ${found}`);
  } else if (!silent) {
    console.warn("[TT] No env file found. Using process.env only.");
  }

  adoptEnvAlias("TT_ACCESS_TOKEN", [
    "TASTYTRADE_ACCESS_TOKEN",
    "TASTYWORKS_ACCESS_TOKEN",
    "TASTY_ACCESS_TOKEN",
    "TT_TOKEN",
    "ACCESS_TOKEN",
  ]);
  adoptEnvAlias("TT_REFRESH_TOKEN", [
    "TASTYTRADE_REFRESH_TOKEN",
    "TASTYWORKS_REFRESH_TOKEN",
    "TASTY_REFRESH_TOKEN",
    "TT_OAUTH_REFRESH_TOKEN",
    "REFRESH_TOKEN",
  ]);
  adoptEnvAlias("TT_CLIENT_ID", ["TASTYTRADE_CLIENT_ID", "TASTYWORKS_CLIENT_ID", "TT_OAUTH_CLIENT_ID", "CLIENT_ID"]);
  adoptEnvAlias("TT_CLIENT_SECRET", [
    "TASTYTRADE_CLIENT_SECRET",
    "TASTYWORKS_CLIENT_SECRET",
    "TASTY_CLIENT_SECRET",
    "TT_OAUTH_CLIENT_SECRET",
    "CLIENT_SECRET",
  ]);
  adoptEnvAlias("TT_USERNAME", [
    "TASTYTRADE_USERNAME",
    "TASTYWORKS_USERNAME",
    "TASTY_USERNAME",
    "TT_LOGIN",
    "LOGIN",
    "USERNAME",
  ]);
  adoptEnvAlias("TT_PASSWORD", [
    "TASTYTRADE_PASSWORD",
    "TASTYWORKS_PASSWORD",
    "TASTY_PASSWORD",
    "TT_LOGIN_PASSWORD",
    "LOGIN_PASSWORD",
    "PASSWORD",
  ]);

  if (!hasValue("TT_ACCOUNT_NUMBER")) {
    const accountAliases = [
      process.env.TT_ACCOUNT,
      process.env.TT_ACCOUNT_NUM,
      process.env.TT_ACCOUNT_ID,
      process.env.TASTYTRADE_ACCOUNT_NUMBER,
      process.env.TASTYWORKS_ACCOUNT_NUMBER,
    ]
      .map((value) => String(value || "").trim())
      .filter(Boolean);
    if (accountAliases.length) process.env.TT_ACCOUNT_NUMBER = accountAliases[0];
  }

  const normalizedBaseUrl = normalizeUrl(process.env.TT_BASE_URL, "https://api.tastytrade.com");
  const normalizedOauthUrl = normalizeUrl(
    process.env.TT_OAUTH_TOKEN_URL,
    "https://api.tastytrade.com/oauth/token"
  );
  const normalizedUserAgent = normalizeUserAgent(process.env.TT_USER_AGENT);
  const normalizedAcceptVersion = normalizeAcceptVersion(process.env.TT_ACCEPT_VERSION);

  const baseHost = assertApiHost("TT_BASE_URL", normalizedBaseUrl);
  const oauthHost = assertApiHost("TT_OAUTH_TOKEN_URL", normalizedOauthUrl);

  process.env.TT_BASE_URL = normalizedBaseUrl;
  process.env.TT_OAUTH_TOKEN_URL = normalizedOauthUrl;
  process.env.TT_USER_AGENT = normalizedUserAgent;
  if (normalizedAcceptVersion) process.env.TT_ACCEPT_VERSION = normalizedAcceptVersion;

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
      hasAccessToken: hasValue("TT_ACCESS_TOKEN"),
      hasRefreshToken: hasValue("TT_REFRESH_TOKEN"),
      hasUsername: hasValue("TT_USERNAME"),
      hasPassword: hasValue("TT_PASSWORD"),
      legacyLoginEnabled: boolFromEnv("TT_ENABLE_LEGACY_LOGIN"),
      userAgent: normalizedUserAgent,
      acceptVersion: process.env.TT_ACCEPT_VERSION || null,
      hasAccountNumber: hasValue("TT_ACCOUNT_NUMBER"),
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
      hasAccessToken: hasValue("TT_ACCESS_TOKEN"),
      hasRefreshToken: hasValue("TT_REFRESH_TOKEN"),
      hasUsername: hasValue("TT_USERNAME"),
      hasPassword: hasValue("TT_PASSWORD"),
      legacyLoginEnabled: boolFromEnv("TT_ENABLE_LEGACY_LOGIN"),
      userAgent: process.env.TT_USER_AGENT || null,
      acceptVersion: process.env.TT_ACCEPT_VERSION || null,
      hasAccountNumber: hasValue("TT_ACCOUNT_NUMBER"),
    },
  };
}
