const money = (value) =>
  value == null
    ? "Unavailable"
    : Number(value).toLocaleString("en-US", {
        style: "currency",
        currency: "USD",
      });
export function spxTradeView(
  ticket,
  { fresh, demoMode, expired = false } = {},
) {
  const t = ticket,
    tracking = t.tracking;
  const fillLabel = demoMode
    ? "Demo fill"
    : t.paper
      ? "Paper position"
      : "Broker-confirmed fill";
  if (t.closedAt)
    return {
      headline:
        t.exitReason === "PROFIT_TARGET"
          ? "Profit target reached. Trade closed."
          : "Trade closed.",
      tone: "neutral",
      reason: `${money(t.realizedPnl)} net realized${demoMode || t.paper ? " in simulation" : ""}. Result retained until the next trading session.`,
      action: "View trade summary",
      fillLabel,
      closed: true,
    };
  if (!fresh)
    return {
      headline:
        tracking?.riskContext?.rule === "THESIS_INVALIDATED"
          ? "Boundary breached; exit pricing unavailable."
          : tracking?.riskContext?.rule === "TIME_EXIT"
            ? "Exit deadline reached; pricing unavailable."
            : "Refresh data before acting.",
      tone: "neutral",
      reason: tracking?.riskContext
        ? `${tracking.riskContext.reason} Refresh broker quotes; no executable exit or closing fill is confirmed.`
        : "Plan tracking is unavailable until fresh market data is verified.",
      action: "Review data status",
      fillLabel,
    };
  if (!t.openedAt && expired)
    return {
      headline: "This trade idea has expired.",
      tone: "neutral",
      reason:
        "Refresh verification before considering an entry. No position is assumed.",
      action: "Review entry details",
      fillLabel: "Idea only / not filled",
    };
  if (!t.openedAt)
    return {
      headline: "Review this trade idea.",
      tone: "neutral",
      reason: t.reason,
      action: demoMode ? "View entry plan" : "Track paper trade",
      fillLabel: "Idea only / not filled",
    };
  const trigger = tracking?.trigger;
  if (trigger === "PROFIT_TARGET")
    return {
      headline: "Review taking profit.",
      tone: "good",
      reason: `The estimated package close meets your ${Math.round(t.target * 100)}% capture target. A closing fill is not yet confirmed.`,
      action: "Review closing details",
      fillLabel,
    };
  if (trigger === "THESIS_INVALIDATED")
    return {
      headline: `Review closing the ${t.strategy === "IRON_CONDOR" ? "condor" : "spread"}.`,
      tone: "bad",
      reason:
        tracking.planGauge?.reason ||
        "The stored entry boundary has been breached.",
      action: "Review closing details",
      fillLabel,
    };
  if (trigger === "LOSS_TRIGGER")
    return {
      headline: "Review reducing risk now.",
      tone: "bad",
      reason:
        "Estimated closing debit reached the stored loss trigger. A stop is not a guaranteed fill.",
      action: "Review closing details",
      fillLabel,
    };
  if (trigger === "TIME_EXIT")
    return {
      headline: "Review closing before the session ends.",
      tone: "warn",
      reason:
        "The stored time-exit rule has triggered. Closing fills still need broker confirmation.",
      action: "Review closing details",
      fillLabel,
    };
  return {
    headline:
      tracking?.planGauge?.tone === "warn"
        ? "Watch the approaching plan limit."
        : "Hold. The trade remains on plan.",
    tone: tracking?.planGauge?.tone || "neutral",
    reason: tracking?.planGauge?.reason || tracking?.reason,
    action: "View exit plan",
    fillLabel,
  };
}
