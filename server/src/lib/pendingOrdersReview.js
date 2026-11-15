import { RISK_POLICY } from "./riskPolicy.js";
import crypto from "node:crypto";

const BPR_RED_PCT = RISK_POLICY.bprCap;
const BPR_YELLOW_PCT = RISK_POLICY.bprWatch;
const DELTA_HARD_LIMIT = 20;
const DELTA_SOFT_LIMIT = 15;
const THETA_HARD_LIMIT = 100;
const THETA_SOFT_LIMIT = 75;
const TICKER_EXPOSURE_LIMIT = 5000;

const PENDING_STATUSES = new Set([
  "received",
  "routed",
  "inflight",
  "contingent",
  "live",
  "cancelrequested",
  "replacerequested",
]);

const TERMINAL_STATUSES = new Set([
  "filled",
  "cancelled",
  "expired",
  "rejected",
  "removed",
  "partiallyremoved",
]);

function normalizeStatus(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}

function safeNum(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function firstFinite(...values) {
  for (const value of values) {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function toDate(value) {
  const d = new Date(value || "");
  return Number.isNaN(d.getTime()) ? null : d;
}

function toDte(dateText) {
  const d = toDate(dateText);
  if (!d) return null;
  const now = new Date();
  const ms = d.setHours(0, 0, 0, 0) - now.setHours(0, 0, 0, 0);
  return Math.ceil(ms / (1000 * 60 * 60 * 24));
}

function parseOptionDteFromSymbol(symbol) {
  const text = String(symbol || "");
  const compact = text.replace(/\s+/g, "");
  const m = compact.match(/([12]\d{3})-?([01]\d)-?([0-3]\d)/);
  if (m) {
    const dte = toDte(`${m[1]}-${m[2]}-${m[3]}`);
    if (Number.isFinite(dte)) return dte;
  }
  const occ = compact.match(/([A-Z]{1,6})(\d{2})(\d{2})(\d{2})[CP]\d+/);
  if (occ) {
    const yy = Number(occ[2]);
    const yyyy = yy >= 70 ? 1900 + yy : 2000 + yy;
    const dte = toDte(`${yyyy}-${occ[3]}-${occ[4]}`);
    if (Number.isFinite(dte)) return dte;
  }
  return null;
}

function estimateOrderDte(order) {
  const legDtes = (order.legs || [])
    .map((leg) => toDte(leg["expiration-date"] || leg["expires-at"] || leg.expiration_date))
    .filter((v) => Number.isFinite(v));
  if (legDtes.length) return Math.min(...legDtes);
  const symbolDtes = (order.legs || [])
    .map((leg) => parseOptionDteFromSymbol(leg.symbol))
    .filter((v) => Number.isFinite(v));
  if (symbolDtes.length) return Math.min(...symbolDtes);
  return parseOptionDteFromSymbol(order.symbol);
}

function inferUnderlying(order) {
  return String(
    order["underlying-symbol"] ||
      order.underlying_symbol ||
      order["underlyingSymbol"] ||
      order.symbol ||
      (order.legs || [])[0]?.symbol ||
      "UNKNOWN"
  )
    .split(" ")[0]
    .toUpperCase();
}

function inferStrategy(order) {
  const text = [
    order["complex-order-tag"],
    order["complex-order-type"],
    order["order-type"],
    order["order-rule"],
    order["orderType"],
    ...(order.legs || []).map((l) => `${l.action || ""} ${l.symbol || ""}`),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  if (text.includes("strangle")) return "short_strangle";
  if (text.includes("iron") && text.includes("condor")) return "iron_condor";
  if (text.includes("vertical") || text.includes("spread")) return "spread";
  if ((order.legs || []).length > 1) return "multi_leg";
  return "single";
}

function isUndefinedRisk(strategy) {
  return ["short_strangle", "strangle", "naked", "single"].includes(String(strategy || "").toLowerCase());
}

function canonicalOrder(order, complexMap) {
  const status = String(order.status || order["status"] || "");
  const normalizedStatus = normalizeStatus(status);
  return {
    id: String(order.id || order["id"] || ""),
    status,
    normalizedStatus,
    accountNumber: String(order["account-number"] || order.account_number || ""),
    underlying: inferUnderlying(order),
    strategy: inferStrategy(order),
    dte: estimateOrderDte(order),
    tif: String(order["time-in-force"] || order.time_in_force || ""),
    orderType: String(order["order-type"] || order.order_type || ""),
    price: firstFinite(order.price, order.value),
    complexOrderId: String(order["complex-order-id"] || order.complex_order_id || ""),
    replacingOrderId: String(order["replacing-order-id"] || order.replacing_order_id || ""),
    replacesOrderId: String(order["replaces-order-id"] || order.replaces_order_id || ""),
    quantity: safeNum(order.size, 0),
    legs: Array.isArray(order.legs) ? order.legs : [],
    updatedAt: String(order["updated-at"] || order.updated_at || ""),
    raw: order,
    complexRaw: complexMap.get(String(order["complex-order-id"] || order.complex_order_id || "")) || null,
  };
}

function dedupeAndGroupOrders(orders) {
  const byId = new Map();
  for (const order of orders) {
    if (!order.id) continue;
    byId.set(order.id, order);
  }
  const rows = [...byId.values()].filter((order) => {
    if (TERMINAL_STATUSES.has(order.normalizedStatus)) return false;
    return PENDING_STATUSES.has(order.normalizedStatus);
  });

  const groups = new Map();
  for (const order of rows) {
    const groupKey =
      order.complexOrderId
        ? `complex:${order.complexOrderId}`
        : order.replacingOrderId || order.replacesOrderId
          ? `replace:${order.replacingOrderId || order.replacesOrderId}`
          : `order:${order.id}`;
    if (!groups.has(groupKey)) groups.set(groupKey, []);
    groups.get(groupKey).push(order);
  }
  return [...groups.entries()].map(([groupKey, items]) => ({ groupKey, items }));
}

function estimateImpactFromDryRun(dryRun) {
  const bpAdd = firstFinite(
    dryRun?.["buying-power-effect"],
    dryRun?.buying_power_effect,
    dryRun?.order?.["buying-power-effect"],
    dryRun?.order?.buying_power_effect,
    dryRun?.["initial-requirement-change"],
    dryRun?.initial_requirement_change
  );
  const thetaAdd = firstFinite(
    dryRun?.["theta-change"],
    dryRun?.theta_change,
    dryRun?.greeks?.theta,
    0
  );
  const deltaAdd = firstFinite(
    dryRun?.["delta-change"],
    dryRun?.delta_change,
    dryRun?.greeks?.delta,
    0
  );
  return {
    bpAdd: safeNum(bpAdd, 0),
    thetaAdd: safeNum(thetaAdd, 0),
    deltaAdd: safeNum(deltaAdd, 0),
  };
}

function buildDryRunPayload(order, accountNumber, fillFraction = 1) {
  const legs = (order.legs || []).map((leg) => ({
    symbol: String(leg.symbol || ""),
    "instrument-type": String(leg["instrument-type"] || leg.instrument_type || "Equity Option"),
    quantity: String(
      Math.max(
        1,
        Math.round(
          Math.abs(safeNum(leg["remaining-quantity"], safeNum(leg.quantity, 1) || 1)) * Math.max(0, Math.min(1, fillFraction))
        )
      )
    ),
    action: String(leg.action || "Buy to Open"),
  })).filter((leg) => leg.symbol);

  if (!legs.length) return null;
  return {
    "account-number": accountNumber,
    "underlying-symbol": order.underlying,
    "order-type": order.orderType || "Limit",
    "time-in-force": order.tif || "Day",
    ...(order.price !== null ? { price: String(order.price) } : {}),
    legs,
  };
}

function deriveTradeQuality(order, ivr, duplicateContracts, eligibleSet) {
  const reasons = [];
  const warnings = [];
  const strategyUndefined = isUndefinedRisk(order.strategy);

  if (eligibleSet.size && !eligibleSet.has(order.underlying)) {
    reasons.push("Not in eligible underlyings list");
  }
  if (Number.isFinite(order.dte) && (order.dte < 30 || order.dte > 65)) {
    reasons.push("DTE outside acceptable range (30-65)");
  }
  if (strategyUndefined && Number.isFinite(ivr) && ivr < 20) {
    reasons.push("IVR < 20 for undefined-risk short premium");
  }
  if (duplicateContracts > 3) {
    warnings.push("Duplicate exposure: >3 contracts same ticker/strategy/expiry");
  }
  if (Number.isFinite(ivr) && ivr >= 20 && ivr < 30) {
    warnings.push("IVR is in weak edge zone (20-29)");
  }
  if (Number.isFinite(order.dte) && order.dte >= 61 && order.dte <= 65) {
    warnings.push("DTE slightly off-plan (61-65)");
  }

  return { reasons, warnings };
}

function statusFromFindings(red, yellow) {
  if (red.length) return "RED";
  if (yellow.length) return "YELLOW";
  return "GREEN";
}

function recommendationForStatus(status, redFindings, yellowFindings) {
  if (status === "GREEN") return null;
  if (status === "RED") {
    if (redFindings.some((r) => r.includes("BPR") || r.includes("theta") || r.includes("delta"))) {
      return "Do not place: would breach BPR/theta/delta limits.";
    }
    if (redFindings.some((r) => r.includes("IVR"))) {
      return "Wait for IVR >= 30 or switch to defined-risk.";
    }
    return "Avoid duplicate exposure or resize to align with risk framework.";
  }
  if (yellowFindings.some((r) => r.includes("IVR"))) return "Prefer defined-risk due to weak IVR edge.";
  if (yellowFindings.some((r) => r.includes("DTE"))) return "Move to 30-60 DTE window for better adherence.";
  return "Reduce size by 1 lot to stay under theta/BPR targets.";
}

function reasonForStatus(status, redFindings, yellowFindings) {
  if (status === "GREEN") return "Fits IVR and 45 DTE plan; keeps BPR/theta within limits.";
  if (status === "RED") return "Violates portfolio limits or premium-selling edge; not aligned with rules.";
  return "Trade is acceptable but slightly off-plan or adds noticeable risk.";
}

function computeScore({ ivr, dte, bpAdd, status, duplicateContracts, portfolioFitGood }) {
  let score = 100;
  const ivrScore = Number.isFinite(ivr) ? Math.max(0, Math.min(25, ((ivr - 20) / 40) * 25)) : 8;
  const dteScore = Number.isFinite(dte) ? Math.max(0, 20 - Math.abs(dte - 45) * 0.8) : 8;
  const bprPenalty = Math.max(0, Math.min(25, safeNum(bpAdd, 0) / 400));
  const duplicatePenalty = duplicateContracts > 3 ? Math.min(12, (duplicateContracts - 3) * 4) : 0;
  score = score - bprPenalty - duplicatePenalty + ivrScore + dteScore + (portfolioFitGood ? 8 : 0);
  if (status === "RED") score -= 35;
  else if (status === "YELLOW") score -= 12;
  return Math.max(0, Math.min(100, Math.round(score)));
}

function buildOrderHash(items) {
  return crypto.createHash("sha256").update(JSON.stringify(items)).digest("hex");
}

function strategyKey(order) {
  const exp = order.legs?.[0]?.["expiration-date"] || order.raw?.["gtc-date"] || "NA";
  return `${order.underlying}|${order.strategy}|${exp}`;
}

function clamp(value, min = 0, max = 1) {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function formatPct(value) {
  return `${(safeNum(value, 0) * 100).toFixed(1)}%`;
}

function truncate(text, max = 120) {
  const s = String(text || "");
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1)}…`;
}

function parseLegQuantity(leg) {
  return Math.max(1, Math.abs(safeNum(leg?.["remaining-quantity"], safeNum(leg?.quantity, 1))));
}

function parseOrderContractCount(order, fillFraction = 1) {
  const quantities = (order.legs || []).map((leg) => parseLegQuantity(leg));
  if (!quantities.length) return 1;
  const full = Math.max(...quantities);
  return Math.max(1, Math.round(full * clamp(fillFraction, 0, 1)));
}

function parseOrderExpiry(order) {
  const dates = (order.legs || [])
    .map((leg) => String(leg["expiration-date"] || leg["expires-at"] || leg.expiration_date || ""))
    .filter(Boolean);
  if (!dates.length) return null;
  return dates.sort()[0];
}

function dteFactor(dte) {
  const days = safeNum(dte, 999);
  if (days <= 21) return 4.0;
  if (days <= 25) return 2.5;
  if (days <= 35) return 1.5;
  return 1.0;
}

function actionIsShort(action) {
  const s = String(action || "").toLowerCase();
  return s.includes("sell");
}

function extractLegSignals(order, fillFraction = 1) {
  const out = {
    deltaAddEst: 0,
    thetaAddEst: 0,
    gammaProxyAdd: 0,
    maxShortDelta: 0,
    spreadPctMax: 0,
    expectedMoveVsUnderlying: null,
    requiredPoints: 0,
    availablePoints: 0,
    missingFields: [],
  };
  const factor = dteFactor(order.dte);
  const legs = order.legs || [];
  for (const leg of legs) {
    const qty = Math.max(1, Math.round(parseLegQuantity(leg) * clamp(fillFraction, 0, 1)));
    const delta = firstFinite(leg.delta, leg?.greeks?.delta);
    const theta = firstFinite(leg.theta, leg?.greeks?.theta);
    const gamma = firstFinite(leg.gamma, leg?.greeks?.gamma);
    const iv = firstFinite(
      leg["implied-volatility"],
      leg.implied_volatility,
      leg.volatility,
      leg?.greeks?.volatility
    );
    const bid = firstFinite(leg["bid-price"], leg.bid_price, leg.bid);
    const ask = firstFinite(leg["ask-price"], leg.ask_price, leg.ask);
    const expectedMove = firstFinite(leg["expected-move"], leg.expected_move);
    const underlyingPrice = firstFinite(
      leg["underlying-price"],
      leg.underlying_price,
      leg["underlying-mark"],
      leg.underlying_mark
    );

    const sign = actionIsShort(leg.action) ? -1 : 1;
    out.requiredPoints += 6;
    if (Number.isFinite(delta)) {
      out.availablePoints += 1;
      out.deltaAddEst += sign * delta * qty * 100;
      if (actionIsShort(leg.action)) out.maxShortDelta = Math.max(out.maxShortDelta, Math.abs(delta));
    } else {
      out.missingFields.push(`delta:${leg.symbol || "leg"}`);
    }
    if (Number.isFinite(theta)) {
      out.availablePoints += 1;
      out.thetaAddEst += sign * theta * qty * 100;
    } else {
      out.missingFields.push(`theta:${leg.symbol || "leg"}`);
    }
    if (Number.isFinite(gamma) && Number.isFinite(delta)) {
      out.availablePoints += 1;
      out.gammaProxyAdd += Math.abs(gamma * delta) * qty * factor;
    } else {
      out.missingFields.push(`gamma:${leg.symbol || "leg"}`);
    }
    if (Number.isFinite(iv)) out.availablePoints += 1;
    else out.missingFields.push(`iv:${leg.symbol || "leg"}`);

    if (Number.isFinite(bid) && Number.isFinite(ask) && ask > 0) {
      out.availablePoints += 1;
      out.spreadPctMax = Math.max(out.spreadPctMax, Math.abs(ask - bid) / ask);
    } else {
      out.missingFields.push(`spread:${leg.symbol || "leg"}`);
    }

    if (Number.isFinite(expectedMove) && Number.isFinite(underlyingPrice) && underlyingPrice > 0) {
      out.availablePoints += 1;
      out.expectedMoveVsUnderlying = Math.abs(expectedMove / underlyingPrice);
    } else {
      out.missingFields.push(`expected_move:${leg.symbol || "leg"}`);
    }
  }
  return out;
}

function buildScenarioFractions(order) {
  const fullContracts = parseOrderContractCount(order, 1);
  if (fullContracts <= 1) return [{ id: "full", fillFraction: 1 }];
  const partialContracts = Math.max(1, Math.floor(fullContracts / 2));
  const partialFraction = partialContracts / fullContracts;
  if (partialFraction >= 1) return [{ id: "full", fillFraction: 1 }];
  return [
    { id: "partial", fillFraction: partialFraction },
    { id: "full", fillFraction: 1 },
  ];
}

function statusRank(status) {
  const s = String(status || "GREEN").toUpperCase();
  if (s === "RED") return 3;
  if (s === "YELLOW") return 2;
  return 1;
}

function pendingSeverityRank(severity) {
  const s = String(severity || "SOFT").toUpperCase();
  if (s === "HARD") return 3;
  if (s === "MEDIUM") return 2;
  return 1;
}

function confidenceFromCompleteness(ratio) {
  if (ratio >= 0.8) return "HIGH";
  if (ratio >= 0.5) return "MED";
  return "LOW";
}

function buildCurrentProjection({ report, positions, netLiq }) {
  const netDelta = safeNum(report?.portfolio?.net_beta_weighted_delta, 0);
  const netTheta = safeNum(report?.portfolio?.net_theta_usd_per_day, 0);
  const bprUsed = safeNum(report?.account?.bpr_used_usd, 0);
  const totalBpr = (report?.tickers || []).reduce((sum, t) => sum + safeNum(t.ticker_bpr_usd, 0), 0);
  const tickerExposureBySymbol = new Map(
    (report?.tickers || []).map((t) => [String(t.symbol || "").toUpperCase(), safeNum(t.ticker_bpr_usd, 0)])
  );
  const contractsByTicker = new Map();
  let nearestDte = null;
  let maxShortDelta = 0;
  let gammaProxy = 0;

  for (const pos of positions || []) {
    const symbol = String(pos["underlying-symbol"] || pos.underlying_symbol || pos.symbol || "").toUpperCase();
    const qty = Math.max(1, Math.abs(safeNum(pos.quantity, 1)));
    contractsByTicker.set(symbol, (contractsByTicker.get(symbol) || 0) + qty);
    const dte = firstFinite(pos.dte, toDte(pos["expiration-date"] || pos["expires-at"] || pos.expiration_date));
    if (Number.isFinite(dte)) nearestDte = nearestDte === null ? dte : Math.min(nearestDte, dte);
    const shortDelta = Math.abs(
      safeNum(
        pos.short_strike_abs_delta_max,
        safeNum(pos.delta_ratio, safeNum(pos.delta, 0))
      )
    );
    maxShortDelta = Math.max(maxShortDelta, shortDelta);
    const gamma = safeNum(pos.gamma, 0);
    const delta = safeNum(pos.delta, 0);
    gammaProxy += Math.abs(gamma * delta) * qty * dteFactor(dte);
  }

  return {
    netLiq,
    netDelta,
    netTheta,
    bprUsed,
    bprUsedPct: netLiq > 0 ? bprUsed / netLiq : 0,
    totalBpr,
    tickerExposureBySymbol,
    contractsByTicker,
    nearestDte,
    maxShortDelta,
    gammaProxy,
  };
}

function simulateScenario({
  baseline,
  order,
  legSignals,
  dryRunImpact,
  dryRunFailed,
  fillFraction,
}) {
  const contractsAdded = parseOrderContractCount(order, fillFraction);
  const deltaImpact = dryRunFailed ? legSignals.deltaAddEst : safeNum(dryRunImpact.deltaAdd, 0);
  const thetaImpact = dryRunFailed ? legSignals.thetaAddEst : safeNum(dryRunImpact.thetaAdd, 0);
  const bpAdd = Math.max(0, safeNum(dryRunImpact.bpAdd, 0));
  const tickerExposureAdd = Math.abs(bpAdd) * (isUndefinedRisk(order.strategy) ? 1.2 : 1);

  const netDeltaAfter = baseline.netDelta + deltaImpact;
  const netThetaAfter = baseline.netTheta + thetaImpact;
  const bprUsedAfter = baseline.bprUsed + bpAdd;
  const bprUsedPctAfter = baseline.netLiq > 0 ? bprUsedAfter / baseline.netLiq : 0;
  const nearestDteAfter =
    Number.isFinite(order.dte) && order.dte !== null
      ? baseline.nearestDte === null
        ? order.dte
        : Math.min(baseline.nearestDte, order.dte)
      : baseline.nearestDte;
  const maxShortDeltaAfter = Math.max(baseline.maxShortDelta, safeNum(legSignals.maxShortDelta, 0));
  const gammaProxyAfter = baseline.gammaProxy + safeNum(legSignals.gammaProxyAdd, 0);

  const exposureMap = new Map(baseline.tickerExposureBySymbol);
  const currentTickerExposure = safeNum(exposureMap.get(order.underlying), 0);
  const tickerExposureAfter = currentTickerExposure + tickerExposureAdd;
  exposureMap.set(order.underlying, tickerExposureAfter);
  const totalBprAfter = Math.max(0, baseline.totalBpr + bpAdd);
  const maxTickerExposure = [...exposureMap.values()].reduce((m, v) => Math.max(m, safeNum(v, 0)), 0);
  const concentrationAfter = totalBprAfter > 0 ? maxTickerExposure / totalBprAfter : 0;

  const contractsMap = new Map(baseline.contractsByTicker);
  const contractsPerTickerAfter = safeNum(contractsMap.get(order.underlying), 0) + contractsAdded;

  return {
    contractsAdded,
    deltaImpact,
    thetaImpact,
    bpAdd,
    metrics: {
      net_delta: netDeltaAfter,
      net_theta: netThetaAfter,
      bpr_used_usd: bprUsedAfter,
      bpr_used_pct: bprUsedPctAfter,
      gamma_proxy: gammaProxyAfter,
      max_short_delta: maxShortDeltaAfter,
      nearest_dte: nearestDteAfter,
      concentration: concentrationAfter,
      ticker_exposure: tickerExposureAfter,
      contracts_per_ticker: contractsPerTickerAfter,
    },
  };
}

function evaluateImpactViolations(simulated) {
  const hard = [];
  const soft = [];
  const m = simulated.metrics;
  if (m.bpr_used_pct > BPR_RED_PCT) hard.push(`BPR over ${BPR_RED_PCT * 100}%`);
  else if (m.bpr_used_pct >= BPR_YELLOW_PCT) soft.push(`BPR between ${BPR_YELLOW_PCT * 100}% and ${BPR_RED_PCT * 100}%`);
  if (Math.abs(m.net_delta) > DELTA_HARD_LIMIT) hard.push("Delta outside ±20");
  else if (Math.abs(m.net_delta) >= DELTA_SOFT_LIMIT) soft.push("Delta in ±15 to ±20 zone");
  if (m.net_theta > THETA_HARD_LIMIT) hard.push("Theta over $100/day");
  else if (m.net_theta >= THETA_SOFT_LIMIT) soft.push("Theta in $75-$100/day zone");
  if (m.ticker_exposure > TICKER_EXPOSURE_LIMIT) hard.push("Ticker exposure over $5,000");
  if (m.max_short_delta > 0.35) hard.push("Max short delta over 0.35");
  else if (m.max_short_delta >= 0.3) soft.push("Max short delta in 0.30-0.35");
  if (safeNum(m.nearest_dte, 999) <= 21) hard.push("Nearest DTE at/under 21");
  else if (safeNum(m.nearest_dte, 999) <= 25) soft.push("Nearest DTE in 22-25 window");
  if (m.concentration >= 0.75) hard.push("Concentration over 75%");
  else if (m.concentration >= 0.7) soft.push("Concentration in 70%-75% zone");
  if (m.contracts_per_ticker > 5) hard.push("Contracts per ticker over 5");
  else if (m.contracts_per_ticker > 3) soft.push("Contracts per ticker over 3");
  return { hard, soft };
}

function orderIntrinsicScore({
  order,
  ivr,
  duplicateContracts,
  eligibleSet,
  legSignals,
  unknownData,
}) {
  let score = 100;
  const hard = [];
  const soft = [];

  if (eligibleSet.size && !eligibleSet.has(order.underlying)) {
    hard.push("Underlying not in eligible list");
    score -= 35;
  }

  if (Number.isFinite(order.dte)) {
    if (order.dte < 30 || order.dte > 65) {
      hard.push("DTE outside 30-65");
      score -= 30;
    } else {
      score -= Math.min(12, Math.abs(order.dte - 45) * 0.5);
      if (order.dte >= 61) {
        soft.push("DTE slightly off-plan (61-65)");
        score -= 8;
      }
    }
  } else {
    soft.push("DTE unavailable");
    score -= 10;
  }

  if (isUndefinedRisk(order.strategy)) {
    if (Number.isFinite(ivr)) {
      if (ivr < 20) {
        hard.push("IVR < 20 for undefined-risk premium");
        score -= 30;
      } else if (ivr < 30) {
        soft.push("IVR 20-29 weak edge zone");
        score -= 12;
      }
    }
  }

  if (Number.isFinite(legSignals.spreadPctMax)) {
    if (legSignals.spreadPctMax > 0.2) {
      hard.push("Liquidity spread too wide");
      score -= 22;
    } else if (legSignals.spreadPctMax > 0.12) {
      soft.push("Liquidity spread elevated");
      score -= 10;
    }
  }

  if (duplicateContracts > 3) {
    soft.push("Duplicate exposure over 3 contracts");
    score -= Math.min(18, (duplicateContracts - 3) * 4);
  }

  if (unknownData) {
    soft.push("UNKNOWN_DATA");
    score -= 15;
  }

  return { score: Math.max(0, Math.min(100, Math.round(score))), hard, soft };
}

function portfolioImpactScore({ violations, simulated, unknownData }) {
  let score = 100;
  score -= violations.hard.length * 25;
  score -= violations.soft.length * 10;
  score -= Math.min(25, safeNum(simulated.metrics.bpr_used_pct, 0) * 25);
  score -= Math.min(18, Math.abs(safeNum(simulated.metrics.net_delta, 0)) / 2.5);
  score -= Math.min(15, safeNum(simulated.metrics.net_theta, 0) / 10);
  if (unknownData) score -= 10;
  return Math.max(0, Math.min(100, Math.round(score)));
}

function deriveStatus({ violations, intrinsic, unknownData, hardGuardBreach }) {
  if (unknownData) return "YELLOW";
  if (hardGuardBreach) return "RED";
  if (violations.hard.length || intrinsic.hard.length || violations.soft.length || intrinsic.soft.length || unknownData) return "YELLOW";
  return "GREEN";
}

function deriveRecommendation(status, hardViolations, softViolations, intrinsic, { unknownData = false } = {}) {
  if (status === "GREEN") return null;
  if (unknownData) return "Insufficient greeks/IV. Review manually before placing.";
  const allHard = [...hardViolations, ...intrinsic.hard];
  const allSoft = [...softViolations, ...intrinsic.soft];
  if (status === "RED") {
    if (allHard.some((x) => x.includes("BPR") || x.includes("Delta") || x.includes("Theta"))) {
      return "Do not place. Would breach portfolio hard guardrails.";
    }
    if (allHard.some((x) => x.includes("DTE") || x.includes("short delta"))) {
      return "Do not place. Move strikes/expiry to reduce near-term gamma risk.";
    }
    return "Do not place. Rule breach detected.";
  }
  if (allSoft.some((x) => x.includes("UNKNOWN_DATA"))) return "Review manually after data refresh; greeks/IV incomplete.";
  if (allSoft.some((x) => x.includes("DTE"))) return "Move to 30-60 DTE for better plan fit.";
  if (allSoft.some((x) => x.includes("IVR"))) return "Prefer defined-risk or wait for higher IVR.";
  if (allSoft.some((x) => x.includes("contracts"))) return "Reduce size to lower concentration risk.";
  return "Acceptable with caution; verify sizing before fill.";
}

function buildOneLiner({ status, hardViolations, softViolations, unknownData }) {
  if (status === "RED") return truncate(`If filled: hard breach (${hardViolations[0] || "portfolio limits"}).`);
  if (unknownData) return truncate("If filled: insufficient greeks/IV; risk estimate capped to YELLOW.");
  if (status === "YELLOW") return truncate(`If filled: soft drift (${softViolations[0] || "constraint proximity"}).`);
  return truncate("If filled: remains within portfolio limits and trade quality fit.");
}

function violationId(message) {
  const m = String(message || "").toUpperCase();
  if (m.includes("UNKNOWN_DATA")) return "UNKNOWN_DATA";
  if (m.includes("BPR")) return "POST_FILL_BPR";
  if (m.includes("DELTA")) return "POST_FILL_DELTA";
  if (m.includes("THETA")) return "POST_FILL_THETA";
  if (m.includes("DTE")) return "POST_FILL_DTE";
  if (m.includes("SHORT DELTA")) return "POST_FILL_SHORT_DELTA";
  if (m.includes("CONCENTRATION")) return "POST_FILL_CONCENTRATION";
  if (m.includes("TICKER EXPOSURE")) return "POST_FILL_TICKER_EXPOSURE";
  if (m.includes("CONTRACTS")) return "POST_FILL_CONTRACTS";
  if (m.includes("IVR")) return "INTRINSIC_IVR";
  if (m.includes("LIQUIDITY")) return "INTRINSIC_LIQUIDITY";
  if (m.includes("ELIGIBLE")) return "INTRINSIC_ELIGIBILITY";
  return "RULE_TRIGGER";
}

export class PendingOrdersReviewService {
  constructor() {
    this.metricsCache = new Map(); // symbol -> { ts, ivr }
    this.dryRunCache = new Map(); // key -> { ts, impact, failed }
  }

  getCachedIvr(symbol, ttlMs) {
    const row = this.metricsCache.get(symbol);
    if (!row) return null;
    if (Date.now() - row.ts > ttlMs) return null;
    return row.ivr;
  }

  async fetchIvr(client, symbols, ttlMs = 120000) {
    const out = new Map();
    const missing = [];
    for (const symbol of symbols) {
      const cached = this.getCachedIvr(symbol, ttlMs);
      if (cached !== null) {
        out.set(symbol, cached);
      } else {
        missing.push(symbol);
      }
    }
    if (missing.length) {
      const metrics = await client.getMarketMetrics(missing).catch(() => []);
      const bySym = new Map(
        (metrics || []).map((m) => [String(m.symbol || "").toUpperCase(), safeNum(m["implied-volatility-rank"], NaN)])
      );
      for (const symbol of missing) {
        const ivr = bySym.get(symbol);
        if (Number.isFinite(ivr)) {
          out.set(symbol, ivr);
          this.metricsCache.set(symbol, { ts: Date.now(), ivr });
        } else {
          out.set(symbol, null);
        }
      }
    }
    return out;
  }

  getDryRunCacheKey(order, scenarioId = "full") {
    return `${order.id}|${order.updatedAt}|${scenarioId}`;
  }

  async dryRunImpact(client, order, accountNumber, { scenarioId = "full", fillFraction = 1 } = {}, ttlMs = 120000) {
    const cacheKey = this.getDryRunCacheKey(order, scenarioId);
    const cached = this.dryRunCache.get(cacheKey);
    if (cached && Date.now() - cached.ts <= ttlMs) return cached;

    const payload = buildDryRunPayload(order, accountNumber, fillFraction);
    if (!payload) {
      const row = { ts: Date.now(), impact: { bpAdd: 0, thetaAdd: 0, deltaAdd: 0 }, failed: true, failedReason: "dry_run_payload_unavailable" };
      this.dryRunCache.set(cacheKey, row);
      return row;
    }

    try {
      const response = await client.dryRunOrder(payload);
      const impact = estimateImpactFromDryRun(response);
      const row = { ts: Date.now(), impact, failed: false, failedReason: "" };
      this.dryRunCache.set(cacheKey, row);
      return row;
    } catch (error) {
      const row = {
        ts: Date.now(),
        impact: { bpAdd: 0, thetaAdd: 0, deltaAdd: 0 },
        failed: true,
        failedReason: error instanceof Error ? error.message : String(error),
      };
      this.dryRunCache.set(cacheKey, row);
      return row;
    }
  }

  async evaluate({ client, accountNumber, balances, report, positions }) {
    let ordersPartial = false;
    const [orders, complexOrders] = await Promise.all([
      client.getLiveOrders(accountNumber).catch(() => {
        ordersPartial = true;
        return [];
      }),
      client.getLiveComplexOrders(accountNumber).catch(() => {
        ordersPartial = true;
        return [];
      }),
    ]);
    const complexMap = new Map((complexOrders || []).map((row) => [String(row.id || ""), row]));
    const canonical = (orders || []).map((order) => canonicalOrder(order, complexMap));
    const grouped = dedupeAndGroupOrders(canonical);
    const pendingCount = grouped.length;
    if (!pendingCount) {
      return {
        lastPulled: new Date().toISOString(),
        pendingCount: 0,
        pendingOrdersTop5: [],
        pendingOrdersAll: [],
        hash: "",
        data_quality: {
          orders_partial: ordersPartial,
          missing_ivr: false,
        },
      };
    }

    const symbols = [...new Set(grouped.map((g) => g.items[0]?.underlying).filter(Boolean))];
    const ivrMap = await this.fetchIvr(client, symbols);
    const missingIvr = [...ivrMap.values()].some((value) => !Number.isFinite(value));
    const netLiq = firstFinite(
      balances?.["net-liquidating-value"],
      balances?.["net-liquidation-value"],
      balances?.["net-liq"],
      balances?.equity,
      report?.account?.net_liq_usd
    );
    const baseline = buildCurrentProjection({ report, positions, netLiq: safeNum(netLiq, 0) });

    const eligibleSet = new Set(
      String(process.env.TT_ELIGIBLE_UNDERLYINGS || "")
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
    );

    const positionCountsByKey = new Map();
    for (const pos of positions || []) {
      const symbol = String(pos["underlying-symbol"] || pos.underlying_symbol || pos.symbol || "").toUpperCase();
      const strategy = inferStrategy(pos);
      const exp = pos["expiration-date"] || pos["expires-at"] || pos.expiration_date || "NA";
      const key = `${symbol}|${strategy}|${exp}`;
      positionCountsByKey.set(key, (positionCountsByKey.get(key) || 0) + Math.max(1, Math.abs(safeNum(pos.quantity, 1))));
    }

    const evaluated = [];
    for (const group of grouped) {
      const primary = [...group.items].sort((a, b) => {
        const pa = PENDING_STATUSES.has(a.normalizedStatus) ? 0 : 1;
        const pb = PENDING_STATUSES.has(b.normalizedStatus) ? 0 : 1;
        if (pa !== pb) return pa - pb;
        return String(a.status).localeCompare(String(b.status));
      })[0];
      if (!primary) continue;
      const ivr = ivrMap.get(primary.underlying);
      const dte = primary.dte;
      const duplicateKey = strategyKey(primary);
      const scenarios = buildScenarioFractions(primary);
      const scenarioEvaluations = [];

      for (const scenario of scenarios) {
        const contractsAdded = parseOrderContractCount(primary, scenario.fillFraction);
        const duplicateContracts = (positionCountsByKey.get(duplicateKey) || 0) + contractsAdded;
        const legSignals = extractLegSignals(primary, scenario.fillFraction);
        const dryRun = await this.dryRunImpact(
          client,
          primary,
          accountNumber,
          { scenarioId: scenario.id, fillFraction: scenario.fillFraction }
        );
        const simulated = simulateScenario({
          baseline,
          order: primary,
          legSignals,
          dryRunImpact: dryRun.impact,
          dryRunFailed: dryRun.failed,
          fillFraction: scenario.fillFraction,
        });
        const violations = evaluateImpactViolations(simulated);
        const requiredPoints = legSignals.requiredPoints + 1; // +IVR
        const availablePoints = legSignals.availablePoints + (Number.isFinite(ivr) ? 1 : 0);
        const completenessRatio = requiredPoints > 0 ? availablePoints / requiredPoints : 1;
        const missingCoreData = !Number.isFinite(ivr) || legSignals.missingFields.some((field) => /delta:|theta:|iv:/.test(field));
        const unknownData = missingCoreData || (!Number.isFinite(legSignals.spreadPctMax) && !dryRun.failed);

        const intrinsic = orderIntrinsicScore({
          order: primary,
          ivr,
          duplicateContracts,
          eligibleSet,
          legSignals,
          unknownData,
        });
        const impactScore = portfolioImpactScore({
          violations,
          simulated,
          unknownData,
        });

        const hardGuardBreach = violations.hard.length > 0;
        const status = deriveStatus({
          violations,
          intrinsic,
          unknownData,
          hardGuardBreach,
        });
        const recommendation = deriveRecommendation(status, violations.hard, violations.soft, intrinsic, { unknownData });
        const oneLiner = buildOneLiner({
          status,
          hardViolations: [...violations.hard, ...intrinsic.hard],
          softViolations: [...violations.soft, ...intrinsic.soft],
          unknownData,
        });

        scenarioEvaluations.push({
          scenario: scenario.id,
          fillFraction: scenario.fillFraction,
          contractsAdded,
          duplicateContracts,
          dryRun,
          legSignals,
          simulated,
          violations,
          intrinsic,
          impactScore,
          status,
          unknownData,
          confidence: confidenceFromCompleteness(completenessRatio),
          dataCompleteness: Number(clamp(completenessRatio, 0, 1).toFixed(3)),
          oneLiner,
          recommendation,
          hard_breach_count: violations.hard.length + intrinsic.hard.length,
          severity_max:
            violations.hard.length || intrinsic.hard.length
              ? "HARD"
              : violations.soft.length || intrinsic.soft.length
                ? "SOFT"
                : "NONE",
        });
      }

      const worstScenario = scenarioEvaluations.sort((a, b) => {
        const statusDiff = statusRank(b.status) - statusRank(a.status);
        if (statusDiff) return statusDiff;
        if (b.hard_breach_count !== a.hard_breach_count) return b.hard_breach_count - a.hard_breach_count;
        const sevDiff = pendingSeverityRank(b.severity_max) - pendingSeverityRank(a.severity_max);
        if (sevDiff) return sevDiff;
        const impactMagA =
          Math.abs(safeNum(a.simulated.metrics.bpr_used_pct, 0) - safeNum(baseline.bprUsedPct, 0)) +
          Math.abs(safeNum(a.simulated.metrics.net_delta, 0) - safeNum(baseline.netDelta, 0)) / 100 +
          Math.abs(safeNum(a.simulated.metrics.net_theta, 0) - safeNum(baseline.netTheta, 0)) / 200;
        const impactMagB =
          Math.abs(safeNum(b.simulated.metrics.bpr_used_pct, 0) - safeNum(baseline.bprUsedPct, 0)) +
          Math.abs(safeNum(b.simulated.metrics.net_delta, 0) - safeNum(baseline.netDelta, 0)) / 100 +
          Math.abs(safeNum(b.simulated.metrics.net_theta, 0) - safeNum(baseline.netTheta, 0)) / 200;
        if (impactMagB !== impactMagA) return impactMagB - impactMagA;
        if (a.impactScore !== b.impactScore) return a.impactScore - b.impactScore;
        return b.intrinsic.score - a.intrinsic.score;
      })[0];

      const intrinsicScore = worstScenario?.intrinsic?.score ?? 0;
      const impactScore = worstScenario?.impactScore ?? 0;
      const finalScore = Math.max(0, Math.min(100, Math.round(intrinsicScore * 0.45 + impactScore * 0.55)));
      const impactMagnitude =
        Math.abs(safeNum(worstScenario.simulated.metrics.bpr_used_pct, 0) - safeNum(baseline.bprUsedPct, 0)) +
        Math.abs(safeNum(worstScenario.simulated.metrics.net_delta, 0) - safeNum(baseline.netDelta, 0)) / 100 +
        Math.abs(safeNum(worstScenario.simulated.metrics.net_theta, 0) - safeNum(baseline.netTheta, 0)) / 200;
      const beforeAfter = {
        before: {
          net_delta: Number(baseline.netDelta.toFixed(2)),
          net_theta: Number(baseline.netTheta.toFixed(2)),
          bpr_used_pct: Number(baseline.bprUsedPct.toFixed(3)),
          gamma_proxy: Number(baseline.gammaProxy.toFixed(3)),
          max_short_delta: Number(baseline.maxShortDelta.toFixed(3)),
          nearest_dte: baseline.nearestDte,
          concentration: baseline.totalBpr > 0
            ? Number(
              (
                [...baseline.tickerExposureBySymbol.values()].reduce((m, v) => Math.max(m, safeNum(v, 0)), 0) /
                baseline.totalBpr
              ).toFixed(3)
            )
            : 0,
        },
        after: {
          net_delta: Number(worstScenario.simulated.metrics.net_delta.toFixed(2)),
          net_theta: Number(worstScenario.simulated.metrics.net_theta.toFixed(2)),
          bpr_used_pct: Number(worstScenario.simulated.metrics.bpr_used_pct.toFixed(3)),
          gamma_proxy: Number(worstScenario.simulated.metrics.gamma_proxy.toFixed(3)),
          max_short_delta: Number(worstScenario.simulated.metrics.max_short_delta.toFixed(3)),
          nearest_dte: worstScenario.simulated.metrics.nearest_dte,
          concentration: Number(worstScenario.simulated.metrics.concentration.toFixed(3)),
        },
      };

      const violationsOut = [
        ...worstScenario.violations.hard.map((v) => ({ id: violationId(v), severity: "HARD", message: v })),
        ...worstScenario.intrinsic.hard.map((v) => ({ id: violationId(v), severity: "HARD", message: v })),
        ...worstScenario.violations.soft.map((v) => ({ id: violationId(v), severity: "SOFT", message: v })),
        ...worstScenario.intrinsic.soft.map((v) => ({ id: violationId(v), severity: "SOFT", message: v })),
      ].slice(0, 8);

      evaluated.push({
        groupId: group.groupKey,
        rank: 0,
        status: worstScenario.status,
        hard_breach_count: worstScenario.hard_breach_count,
        severity_max: worstScenario.severity_max,
        score: finalScore,
        order_intrinsic_score: intrinsicScore,
        portfolio_impact_score: impactScore,
        impact_magnitude: Number(impactMagnitude.toFixed(4)),
        underlying: primary.underlying,
        strategy: primary.strategy,
        dte: Number.isFinite(dte) ? dte : null,
        expiry: parseOrderExpiry(primary),
        ivr: Number.isFinite(ivr) ? Number(ivr.toFixed(1)) : null,
        impact: {
          bpAdd: Number(worstScenario.simulated.bpAdd.toFixed(2)),
          thetaAdd: Number(worstScenario.simulated.thetaImpact.toFixed(2)),
          deltaAdd: Number(worstScenario.simulated.deltaImpact.toFixed(2)),
        },
        one_liner_reason: worstScenario.oneLiner,
        reasonOneLiner: worstScenario.oneLiner,
        recommendation: worstScenario.status === "GREEN" ? null : worstScenario.recommendation,
        confidence: worstScenario.confidence,
        simulation_assumptions: {
          pricing: "mid_price_when_available_else_dry_run_proxy",
          fill_model: "worst_case_of_partial_and_full_fill",
          scenario_selected: worstScenario.scenario,
        },
        post_fill_deltas: beforeAfter,
        violations: violationsOut,
        warnings: violationsOut.map((v) => `${v.severity}: ${v.message}`).slice(0, 6),
        data_quality: {
          unknown_data: worstScenario.unknownData,
          completeness: worstScenario.dataCompleteness,
          scenario_used: worstScenario.scenario,
        },
        raw: {
          orderId: primary.id,
          status: primary.status,
          timeInForce: primary.tif,
          legs: primary.legs,
          scenario_used: worstScenario.scenario,
          fill_fraction_used: worstScenario.fillFraction,
          groupOrders: group.items.map((o) => ({ id: o.id, status: o.status, tif: o.tif })),
        },
      });
    }

    const sorted = evaluated
      .sort((a, b) => {
        const byStatus = statusRank(b.status) - statusRank(a.status);
        if (byStatus) return byStatus;
        if (b.hard_breach_count !== a.hard_breach_count) return b.hard_breach_count - a.hard_breach_count;
        const sevDiff = pendingSeverityRank(b.severity_max) - pendingSeverityRank(a.severity_max);
        if (sevDiff) return sevDiff;
        if (b.impact_magnitude !== a.impact_magnitude) return b.impact_magnitude - a.impact_magnitude;
        if (b.order_intrinsic_score !== a.order_intrinsic_score) return b.order_intrinsic_score - a.order_intrinsic_score;
        const sym = a.underlying.localeCompare(b.underlying);
        if (sym) return sym;
        return String(a.raw?.orderId || "").localeCompare(String(b.raw?.orderId || ""));
      })
      .map((item, idx) => ({ ...item, rank: idx + 1 }));

    return {
      lastPulled: new Date().toISOString(),
      pendingCount: sorted.length,
      pendingOrdersTop5: sorted.slice(0, 5),
      pendingOrdersAll: sorted,
      data_quality: {
        orders_partial: ordersPartial,
        missing_ivr: missingIvr,
      },
      hash: buildOrderHash(
        sorted.map((row) => ({
          groupId: row.groupId,
          status: row.status,
          score: row.score,
          impact: row.portfolio_impact_score,
          intrinsic: row.order_intrinsic_score,
          warnings: row.warnings,
        }))
      ),
    };
  }
}
