const ACTION_GUIDANCE = {
  freeze_new_trades: {
    label: "Freeze New Trades",
    description: "Stop opening new positions until buying power usage is back in range.",
    tone: "red",
  },
  reduce_largest_positions: {
    label: "Reduce Largest Positions",
    description: "Trim the biggest BPR positions first to quickly lower risk.",
    tone: "red",
  },
  rebalance_delta: {
    label: "Rebalance Delta",
    description: "Bring portfolio beta-weighted delta back toward neutral.",
    tone: "red",
  },
  add_counter_delta_trade_or_reduce_directional: {
    label: "Counter-Delta Hedge",
    description: "Add hedge or reduce directional exposure to flatten portfolio delta.",
    tone: "red",
  },
  close_winners_early: {
    label: "Close Winners Early",
    description: "Harvest gains on profitable trades to reduce gamma/theta pressure.",
    tone: "yellow",
  },
  reduce_largest_theta_positions: {
    label: "Reduce High-Theta Trades",
    description: "Scale down trades contributing the most theta risk.",
    tone: "red",
  },
  scan_for_new_45dte_trades: {
    label: "Scan New 45 DTE Trades",
    description: "Find new entries in 30-60 DTE with target short delta and defined risk.",
    tone: "green",
  },
  reduce_ticker_size: {
    label: "Reduce Ticker Size",
    description: "Lower total BPR in this underlying under the max threshold.",
    tone: "red",
  },
  close_or_roll: {
    label: "Close or Roll",
    description: "At 21 DTE or lower, close or roll out in time per your playbook.",
    tone: "red",
  },
  evaluate_roll_out_in_time: {
    label: "Evaluate Roll Out",
    description: "Assess rolling to a later expiry to reduce near-term risk.",
    tone: "yellow",
  },
  reduce_size_if_needed: {
    label: "Reduce Size if Needed",
    description: "Cut contract count if risk remains elevated after adjustments.",
    tone: "yellow",
  },
  monitor: {
    label: "Monitor Closely",
    description: "Keep this position on close watch for threshold deterioration.",
    tone: "yellow",
  },
  prepare_roll_plan: {
    label: "Prepare Roll Plan",
    description: "Prepare strikes/expiry candidates before a forced adjustment is required.",
    tone: "yellow",
  },
  evaluate_roll: {
    label: "Evaluate Roll",
    description: "Evaluate rolling strikes or expiry to lower touch probability.",
    tone: "yellow",
  },
  reduce_gamma_risk: {
    label: "Reduce Gamma Risk",
    description: "Lower near-the-money short option exposure to reduce path risk.",
    tone: "red",
  },
  close_position: {
    label: "Close Position",
    description: "Take profit per system rule when max-profit threshold is reached.",
    tone: "green",
  },
  reduce_or_close_before_earnings: {
    label: "Reduce Before Earnings",
    description: "Exit or reduce position before earnings event risk window.",
    tone: "red",
  },
  confirm_earnings_intent_flag: {
    label: "Confirm Earnings Intent",
    description: "Verify this earnings exposure is intentional and sized appropriately.",
    tone: "yellow",
  },
  verify_roll_credit_or_risk_reduction: {
    label: "Validate Roll Economics",
    description: "Only roll if the trade collects net credit or meaningfully reduces risk.",
    tone: "yellow",
  },
  roll_to_35_60_dte: {
    label: "Roll To 35-60 DTE",
    description: "Roll out in time so the new position lands between 35 and 60 DTE.",
    tone: "yellow",
  },
  target_short_delta_16_25: {
    label: "Target 0.16-0.25 Delta",
    description: "Set new short strike so absolute short delta is between 0.16 and 0.25.",
    tone: "yellow",
  },
  avoid_earnings_week_roll_unless_intentional: {
    label: "Avoid Earnings-Week Roll",
    description: "Do not roll into earnings week unless this event risk is explicitly intentional.",
    tone: "red",
  },
  reduce_size_or_exit: {
    label: "Reduce Size Or Exit",
    description: "After repeated adjustments or failed roll constraints, reduce exposure or close the trade.",
    tone: "red",
  },
  convert_to_defined_risk_structure: {
    label: "Convert To Defined Risk",
    description: "When one side is tested and the opposite side is nearly worthless, consider iron condor or vertical conversion to reduce tail risk.",
    tone: "yellow",
  },
  no_immediate_action: {
    label: "No Immediate Action",
    description: "No urgent change required right now; keep monitoring per system checks.",
    tone: "green",
  },
  prefer_45dte_next_cycle: {
    label: "Prefer 45 DTE Next Cycle",
    description: "For next entry cycle, target around 45 DTE to improve capital efficiency.",
    tone: "green",
  },
  review_gamma_exposure: {
    label: "Review Gamma Exposure",
    description: "Review near-term option positions driving gamma risk acceleration.",
    tone: "yellow",
  },
  monitor_near_term_dte_positions: {
    label: "Monitor Near-Term DTE",
    description: "Increase monitoring frequency for positions approaching 35 DTE and below.",
    tone: "yellow",
  },
  reduce_near_term_gamma: {
    label: "Reduce Near-Term Gamma",
    description: "Reduce or adjust positions with high gamma risk, especially at low DTE.",
    tone: "red",
  },
  reduce_short_strangle_exposure: {
    label: "Reduce Short Strangles",
    description: "Lower total BPR allocated to short strangles across all underlyings.",
    tone: "red",
  },
  rebalance_strategy_mix: {
    label: "Rebalance Strategy Mix",
    description: "Rebalance strategy allocation to avoid over-concentration in one strategy type.",
    tone: "yellow",
  },
  increase_defined_risk_allocation: {
    label: "Increase Defined Risk",
    description: "When VIX is elevated, increase defined-risk spreads/iron condors share of BPR.",
    tone: "yellow",
  },
  avoid_new_undefined_risk_until_rebalanced: {
    label: "Pause Undefined Risk",
    description: "Avoid adding undefined-risk trades until allocation is rebalanced.",
    tone: "red",
  },
  reduce_single_name_undefined_risk: {
    label: "Reduce Single-Name Risk",
    description: "Cut undefined-risk exposure in single names to keep concentration within limit.",
    tone: "red",
  },
  shift_to_defined_risk_structures: {
    label: "Shift To Defined Risk",
    description: "Replace part of undefined-risk book with defined-risk structures.",
    tone: "yellow",
  },
  stagger_expirations: {
    label: "Stagger Expirations",
    description: "Spread positions across expirations to reduce cycle clustering risk.",
    tone: "yellow",
  },
  avoid_new_positions_in_dominant_cycle: {
    label: "Avoid Dominant Cycle",
    description: "Do not add more positions to the currently dominant expiration cycle.",
    tone: "yellow",
  },
};

function titleFromSnake(value) {
  return String(value || "")
    .split("_")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export function getActionGuidance(action) {
  const match = ACTION_GUIDANCE[action];
  if (match) return match;
  return {
    label: titleFromSnake(action),
    description: "Review this action and apply your portfolio risk management workflow.",
    tone: "yellow",
  };
}
