import {stableId} from "./store.mjs";

export const conditionFields = ["direction", "amount_minor", "min_amount_minor", "max_amount_minor",
  "description", "description_mode"];

export const normalizeMatch = text => text.normalize("NFC").trim().toLowerCase();
export const movementDirection = delta => delta > 0 ? "inflow" : "outflow";

function cents(value) {
  if (value === undefined) return null;
  if (typeof value === "string" && /^\d+$/.test(value)) value = Number(value);
  if (!Number.isSafeInteger(value) || value <= 0)
    throw new Error("Use positive integer cents for rule amounts. Choose direction separately.");
  return value;
}

export function ruleConditions(input) {
  const {direction = "both", amount_minor, min_amount_minor, max_amount_minor, description, description_mode} = input;
  if (!["inflow","outflow","both"].includes(direction))
    throw new Error("Choose inflow, outflow or both for direction.");
  if (amount_minor !== undefined && (min_amount_minor !== undefined || max_amount_minor !== undefined))
    throw new Error("Choose an exact amount or a range.");
  const exact = cents(amount_minor);
  const min = exact ?? cents(min_amount_minor), max = exact ?? cents(max_amount_minor);
  if (min != null && max != null && min > max) throw new Error("Minimum amount exceeds maximum amount.");
  if (description !== undefined || description_mode !== undefined) {
    if (typeof description !== "string" || !description.trim())
      throw new Error("Supply a nonempty description to match.");
    if (description_mode !== undefined && !["exact","starts_with","contains"].includes(description_mode))
      throw new Error("Choose exact, starts_with or contains for description_mode.");
  }
  return {
    match_direction: direction,
    match_min_amount_minor: min,
    match_max_amount_minor: max,
    match_description: description === undefined ? null : normalizeMatch(description),
    match_description_mode: description === undefined ? null : description_mode ?? "exact",
  };
}

export function conditionInput(rule) {
  const {match_min_amount_minor:min, match_max_amount_minor:max} = rule;
  const input = {};
  if (min != null && min === max) input.amount_minor = String(min);
  else {
    if (min != null) input.min_amount_minor = String(min);
    if (max != null) input.max_amount_minor = String(max);
  }
  if (rule.match_description != null) {
    input.description = rule.match_description;
    input.description_mode = rule.match_description_mode;
  }
  return input;
}

export function matchesMovement(rule, delta, description) {
  const direction = rule.match_direction ?? "both";
  if (direction !== "both" && direction !== movementDirection(delta)) return false;
  const amount = Math.abs(delta);
  if (rule.match_min_amount_minor != null && amount < rule.match_min_amount_minor) return false;
  if (rule.match_max_amount_minor != null && amount > rule.match_max_amount_minor) return false;
  const search = rule.match_description;
  if (search == null) return true;
  if (!description) return false;
  const text = normalizeMatch(description);
  if (rule.match_description_mode === "contains") return text.includes(search);
  if (rule.match_description_mode === "starts_with") return text.startsWith(search);
  return text === search;
}

export function payeeRuleId(account, payee, rule = {}) {
  const parts = [account, normalizeMatch(payee)];
  if (rule.match_direction && rule.match_direction !== "both") parts.push(rule.match_direction);
  const extra = conditionInput(rule);
  if (Object.keys(extra).length) parts.push(extra);
  return stableId("payee_rule", ...parts);
}
