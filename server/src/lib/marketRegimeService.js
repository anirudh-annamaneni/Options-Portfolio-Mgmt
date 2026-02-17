import fs from "node:fs";
import path from "node:path";

function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function asNum(value, fallback = null) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function sma(series, period, endIndex = series.length - 1) {
  if (!Array.isArray(series) || period <= 0 || endIndex < period - 1) return null;
  let sum = 0;
  for (let i = endIndex - period + 1; i <= endIndex; i += 1) {
    const v = asNum(series[i], null);
    if (!Number.isFinite(v)) return null;
    sum += v;
  }
  return sum / period;
}

function rsi14(closes) {
  if (!Array.isArray(closes) || closes.length < 15) return null;
  let gains = 0;
  let losses = 0;
  for (let i = closes.length - 14; i < closes.length; i += 1) {
    const prev = asNum(closes[i - 1], null);
    const curr = asNum(closes[i], null);
    if (!Number.isFinite(prev) || !Number.isFinite(curr)) return null;
    const diff = curr - prev;
    if (diff >= 0) gains += diff;
    else losses += Math.abs(diff);
  }
  if (losses === 0) return 100;
  const rs = gains / losses;
  return 100 - (100 / (1 + rs));
}

function slopePct(current, previous) {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous === 0) return null;
  return ((current - previous) / Math.abs(previous)) * 100;
}

function isoDate(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

function normalizeBaseUrl(raw, fallback) {
  const value = String(raw || fallback || "").trim();
  if (!value) return fallback;
  if (value.startsWith("http://") || value.startsWith("https://")) {
    return value.replace(/\/+$/, "");
  }
  return `https://${value.replace(/\/+$/, "")}`;
}

export class MarketRegimeService {
  constructor({
    statePath,
    symbol = "SPY",
    historyTtlMs = Number(process.env.SPY_HISTORY_CACHE_TTL_MS || 6 * 60 * 60 * 1000),
    minBars = 260,
  } = {}) {
    this.symbol = symbol;
    this.historyTtlMs = historyTtlMs;
    this.minBars = minBars;
    this.statePath =
      statePath || path.resolve(process.cwd(), "server/data/market_regime_state.json");
    this.state = this.loadState();
  }

  loadState() {
    try {
      if (!fs.existsSync(this.statePath)) {
        return { history: [], historyFetchedAt: null, alignmentMemory: {} };
      }
      const parsed = JSON.parse(fs.readFileSync(this.statePath, "utf-8"));
      return {
        history: Array.isArray(parsed?.history) ? parsed.history : [],
        historyFetchedAt: parsed?.historyFetchedAt || null,
        alignmentMemory: parsed?.alignmentMemory && typeof parsed.alignmentMemory === "object"
          ? parsed.alignmentMemory
          : {},
      };
    } catch {
      return { history: [], historyFetchedAt: null, alignmentMemory: {} };
    }
  }

  saveState() {
    try {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
      fs.writeFileSync(this.statePath, JSON.stringify(this.state, null, 2));
    } catch {
      // best effort only
    }
  }

  async fetchMassiveHistory() {
    const apiKey = String(
      process.env.MASSIVE_API_KEY ||
      process.env.POLYGON_API_KEY ||
      ""
    ).trim();
    if (!apiKey) return null;
    const baseUrl = normalizeBaseUrl(
      process.env.MASSIVE_BASE_URL,
      "https://api.massive.com"
    );
    const to = new Date();
    const from = new Date(to);
    from.setDate(from.getDate() - 400);
    const fromText = from.toISOString().slice(0, 10);
    const toText = to.toISOString().slice(0, 10);
    const url =
      `${baseUrl}/v2/aggs/ticker/${this.symbol}/range/1/day/${fromText}/${toText}` +
      `?adjusted=true&sort=asc&limit=50000&apiKey=${encodeURIComponent(apiKey)}`;
    const resp = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": process.env.MASSIVE_USER_AGENT || "options-portfolio-mgmt/1.0",
      },
    });
    if (!resp.ok) throw new Error(`massive_aggs_failed ${resp.status}`);
    const json = await resp.json();
    const bars = Array.isArray(json?.results)
      ? json.results
        .map((row) => ({
          t: row?.t ? new Date(row.t).toISOString() : null,
          o: asNum(row?.o, null),
          h: asNum(row?.h, null),
          l: asNum(row?.l, null),
          c: asNum(row?.c, null),
          v: asNum(row?.v, null),
        }))
        .filter((row) => row.t && Number.isFinite(row.c))
      : [];
    return bars;
  }

  async getHistory() {
    const now = Date.now();
    const fetchedAt = Date.parse(this.state.historyFetchedAt || "");
    const fresh =
      Number.isFinite(fetchedAt) &&
      now - fetchedAt < this.historyTtlMs &&
      Array.isArray(this.state.history) &&
      this.state.history.length >= this.minBars;
    if (fresh) return { bars: this.state.history, freshness: "FRESH", source: "cache" };

    try {
      const bars = await this.fetchMassiveHistory();
      if (Array.isArray(bars) && bars.length >= this.minBars) {
        this.state.history = bars.slice(-Math.max(this.minBars, 300));
        this.state.historyFetchedAt = new Date().toISOString();
        this.saveState();
        return { bars: this.state.history, freshness: "FRESH", source: "massive_aggs_daily" };
      }
    } catch {
      // fall through
    }

    if (Array.isArray(this.state.history) && this.state.history.length >= this.minBars) {
      return { bars: this.state.history, freshness: "STALE", source: "cache" };
    }
    return { bars: [], freshness: "UNAVAILABLE", source: "none" };
  }

  computeRegime({ bars, livePrice, nowIso }) {
    if (!Array.isArray(bars) || bars.length < 220) {
      return {
        market_regime: {
          symbol: this.symbol,
          as_of: nowIso,
          source: {
            realtime: "tastytrade_dxlink",
            history: "massive_aggs_daily",
            history_freshness: "UNAVAILABLE",
          },
          trend: "NEUTRAL",
          confidence: "LOW",
          score: null,
          reasons: ["Insufficient SPY history."],
        },
      };
    }

    const closes = bars.map((row) => asNum(row.c, null)).filter((v) => Number.isFinite(v));
    if (closes.length < 220) {
      return {
        market_regime: {
          symbol: this.symbol,
          as_of: nowIso,
          source: {
            realtime: "tastytrade_dxlink",
            history: "massive_aggs_daily",
            history_freshness: "UNAVAILABLE",
          },
          trend: "NEUTRAL",
          confidence: "LOW",
          score: null,
          reasons: ["Insufficient SPY close series."],
        },
      };
    }

    const effectiveCloses = closes.slice();
    const latestClose = effectiveCloses[effectiveCloses.length - 1];
    const price = Number.isFinite(asNum(livePrice, null)) ? asNum(livePrice, null) : latestClose;
    effectiveCloses[effectiveCloses.length - 1] = price;
    const end = effectiveCloses.length - 1;

    const sma20 = sma(effectiveCloses, 20, end);
    const sma50 = sma(effectiveCloses, 50, end);
    const sma200 = sma(effectiveCloses, 200, end);
    const sma50Prev10 = sma(effectiveCloses, 50, end - 10);
    const sma200Prev20 = sma(effectiveCloses, 200, end - 20);
    const rsi = rsi14(effectiveCloses);
    const slope50 = slopePct(sma50, sma50Prev10);
    const slope200 = slopePct(sma200, sma200Prev20);

    const t1 = clamp01((sma50 - sma200) / (0.04 * price));
    const t2 = clamp01((price - sma200) / (0.06 * price));
    const trendScore = (0.6 * t1) + (0.4 * t2);
    const momScore = clamp01((rsi - 45) / 20);
    const s50 = clamp01(slope50 / 0.8);
    const s200 = clamp01(slope200 / 0.6);
    const slopeScore = (0.7 * s50) + (0.3 * s200);
    const regimeScore = (0.5 * trendScore) + (0.3 * slopeScore) + (0.2 * momScore);

    let trend = "NEUTRAL";
    if (regimeScore >= 0.65 && price > sma50) trend = "BULLISH";
    else if (regimeScore <= 0.35 && price < sma50) trend = "BEARISH";

    const spread = Math.abs(sma50 - sma200);
    const alignedRsi =
      (trend === "BULLISH" && rsi > 55) || (trend === "BEARISH" && rsi < 45);
    let confidence = "LOW";
    let confirmations = 0;
    if (spread > 0.02 * price) confirmations += 1;
    if (alignedRsi) confirmations += 1;
    if ((trend === "BULLISH" && slope50 > 0) || (trend === "BEARISH" && slope50 < 0)) confirmations += 1;
    if (confirmations >= 2) confidence = "HIGH";
    else if (confirmations === 1) confidence = "MEDIUM";

    const reasons = [];
    if (price > sma200) reasons.push("Price above SMA200");
    else reasons.push("Price below SMA200");
    if (sma20 > sma50 && sma50 > sma200) reasons.push("MA stack bullish (20 > 50 > 200)");
    else if (sma20 < sma50 && sma50 < sma200) reasons.push("MA stack bearish (20 < 50 < 200)");
    else reasons.push("MA stack mixed");
    if (Number.isFinite(slope50)) reasons.push(`SMA50 slope ${slope50 >= 0 ? "+" : ""}${slope50.toFixed(2)}% over 10d`);

    return {
      market_regime: {
        symbol: this.symbol,
        as_of: nowIso,
        source: {
          realtime: "tastytrade_dxlink",
          history: "massive_aggs_daily",
          history_freshness: "FRESH",
        },
        price: Number(price.toFixed(2)),
        sma: {
          sma20: Number(sma20.toFixed(2)),
          sma50: Number(sma50.toFixed(2)),
          sma200: Number(sma200.toFixed(2)),
        },
        slopes: {
          sma50_10d_pct: Number(slope50.toFixed(2)),
          sma200_20d_pct: Number(slope200.toFixed(2)),
        },
        rsi14: Number(rsi.toFixed(2)),
        score: Number(regimeScore.toFixed(4)),
        trend,
        confidence,
        reasons: reasons.slice(0, 3),
        stats: {
          spy_vs_50d_pct: Number((((price - sma50) / sma50) * 100).toFixed(2)),
          sma50_vs_200d_pct: Number((((sma50 - sma200) / sma200) * 100).toFixed(2)),
          rsi14: Number(rsi.toFixed(2)),
        },
      },
    };
  }

  computeAlignment({ marketRegime, portfolio = {}, nowIso }) {
    const status = String(portfolio.status || "UNKNOWN").toUpperCase();
    const netDelta = asNum(portfolio.net_delta, 0);
    const netLiq = asNum(portfolio.net_liq, 0);
    const deltaEnvelope = asNum(portfolio.delta_envelope, null);
    const price = asNum(marketRegime?.price, null);

    const marketDir =
      marketRegime?.trend === "BULLISH" ? 1 : marketRegime?.trend === "BEARISH" ? -1 : 0;
    const deadzone = Number.isFinite(deltaEnvelope) ? 0.15 * deltaEnvelope : 0;
    const portfolioDir = Math.abs(netDelta) <= deadzone ? 0 : netDelta > 0 ? 1 : -1;
    const netDeltaDollars =
      Number.isFinite(price) ? netDelta * price : 0;
    const dirExposurePct =
      Number.isFinite(netLiq) && netLiq > 0 ? Math.abs(netDeltaDollars) / netLiq : 0;
    const magnitudeMeaningful =
      (Number.isFinite(deltaEnvelope) ? Math.abs(netDelta) >= 0.35 * deltaEnvelope : false) ||
      dirExposurePct >= 0.03;
    const misaligned =
      (marketDir === 1 && portfolioDir === -1) ||
      (marketDir === -1 && portfolioDir === 1);
    const confidence = String(marketRegime?.confidence || "LOW").toUpperCase();
    const confidencePass = confidence === "HIGH" || confidence === "MEDIUM";

    const baseAlert =
      status === "RED" &&
      misaligned &&
      magnitudeMeaningful &&
      confidencePass &&
      marketDir !== 0;

    const dayKey = isoDate(nowIso) || new Date().toISOString().slice(0, 10);
    const memoryKey = `${this.symbol}_${marketRegime?.trend || "NEUTRAL"}_${portfolioDir}`;
    const memory = this.state.alignmentMemory[memoryKey] || {
      consecutive: 0,
      first_seen_at: null,
      last_seen_at: null,
      last_alert_day: null,
      last_alert_severity: null,
    };

    if (baseAlert) {
      memory.consecutive = Number(memory.consecutive || 0) + 1;
      memory.first_seen_at = memory.first_seen_at || nowIso;
      memory.last_seen_at = nowIso;
    } else {
      memory.consecutive = 0;
      memory.first_seen_at = null;
      memory.last_seen_at = nowIso;
    }

    const heldMs =
      memory.first_seen_at ? Math.max(0, Date.parse(nowIso) - Date.parse(memory.first_seen_at)) : 0;
    const severity = dirExposurePct >= 0.06 ? "RED+" : "RED";
    const debouncePass = memory.consecutive >= 2 || heldMs >= 10 * 60 * 1000;
    const cooldownPass =
      memory.last_alert_day !== dayKey ||
      (memory.last_alert_day === dayKey && memory.last_alert_severity !== severity);
    const shouldAlert = baseAlert && debouncePass && cooldownPass;

    if (shouldAlert) {
      memory.last_alert_day = dayKey;
      memory.last_alert_severity = severity;
    }
    this.state.alignmentMemory[memoryKey] = memory;
    this.saveState();

    const reasons = [];
    if (status !== "RED") reasons.push("Portfolio status gate requires RED.");
    if (!misaligned) reasons.push("Portfolio direction aligned or neutral.");
    if (!magnitudeMeaningful) reasons.push("Directional exposure below material threshold.");
    if (!confidencePass) reasons.push("Regime confidence is low.");
    if (!debouncePass) reasons.push("Debounce not satisfied yet.");
    if (!cooldownPass) reasons.push("Cooldown active for today.");

    return {
      market_alignment: {
        enabled: true,
        evaluated: true,
        portfolio_status_gate: "RED_ONLY",
        direction_exposure: {
          net_delta: Number(netDelta.toFixed(4)),
          net_delta_dollars: Number(netDeltaDollars.toFixed(2)),
          net_liq: Number(netLiq.toFixed(2)),
          dir_exposure_pct: Number(dirExposurePct.toFixed(4)),
          delta_envelope: Number.isFinite(deltaEnvelope) ? Number(deltaEnvelope.toFixed(4)) : null,
        },
        portfolio_dir: portfolioDir,
        market_dir: marketDir,
        misaligned,
        severity: shouldAlert ? severity : "NONE",
        alert: {
          should_alert: shouldAlert,
          cooldown_key: `${this.symbol}_TREND_MISALIGN_${dayKey}`,
          message: shouldAlert
            ? `Market trend is ${marketRegime?.trend} but portfolio direction is opposite with material exposure (${(dirExposurePct * 100).toFixed(1)}% of Net Liq). Consider small delta neutralization.`
            : "Alignment tracked. Alerts only trigger in RED states.",
        },
        alert_eligible: shouldAlert,
        reasons,
      },
    };
  }

  async evaluate({ spyLivePrice, portfolio = {}, now = new Date().toISOString() } = {}) {
    const history = await this.getHistory();
    const regimeResult = this.computeRegime({
      bars: history.bars,
      livePrice: spyLivePrice,
      nowIso: now,
    });
    if (regimeResult?.market_regime?.source) {
      regimeResult.market_regime.source.history_freshness = history.freshness;
      regimeResult.market_regime.source.history = history.source;
    }
    const alignmentResult = this.computeAlignment({
      marketRegime: regimeResult.market_regime,
      portfolio,
      nowIso: now,
    });
    return {
      market_regime: regimeResult.market_regime,
      market_alignment: alignmentResult.market_alignment,
    };
  }
}
