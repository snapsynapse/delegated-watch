import { PROVIDER_COST_FIELD, validateProviderReportedCost } from "./receipt-schema.js";

// Structural privacy checks supplement, rather than prove, semantic scrubbing.
// Return field positions and rule names only, never matching source values.
const FIELDS = new Set([
  "schema_version", "date", "timezone", "source", "provider", "surface",
  "account_alias", "machine_alias", "origin", "interval", "snapshot_key",
  "dedupe_key", "authority", "models", "tokens", "calls", "fidelity",
  "provenance", "correlation_keys", "capture_method", "coverage",
  "coverage_reasons", "token_components", PROVIDER_COST_FIELD
]);
const TOKEN_COMPONENT_FIELDS = new Set([
  "schema_version",
  "input_tokens",
  "output_tokens",
  "cached_input_tokens",
  "cache_write_tokens",
  "reasoning_tokens"
]);
const PATTERNS = [
  // Keys for the providers this repository talks to, and the credentials most
  // often pasted by mistake: GitHub, GitLab, Hugging Face, Slack, AWS, Google.
  ["secret-like token", /\b(?:sk-|pplx-|gh[opsur]_|github_pat_|glpat-|gsk_|xai-|hf_|xox[a-z]-|xapp-)[A-Za-z0-9_-]{16,}/],
  ["secret-like token", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bAIza[A-Za-z0-9_-]{35}/],
  // A JSON Web Token: two base64url JSON objects and a signature.
  ["secret-like token", /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+/],
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  // A template placeholder such as `Bearer ${key}` names a variable, not a
  // credential; any literal token that follows the scheme still matches.
  ["authorization header", /\bBearer\s+(?!\$\{)\S+/i],
  ["absolute user path", /(?:\/(?:Users|home)\/[^/\s]+|[A-Z]:\\Users\\[^\\\s]+)/i],
  ["email address", /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i],
  ["URL", /(?:https?|file):\/\//i],
  ["markup", /<\/?[a-z][^>]*>/i]
];

export function privateTextFindings(value) {
  if (typeof value !== "string") return ["expected text"];
  // Claude transcripts use this literal model marker for synthetic events.
  const text = value.replaceAll("<synthetic>", "synthetic");
  return [...new Set(PATTERNS.filter(([, pattern]) => pattern.test(text)).map(([name]) => name))];
}

export function receiptPrivacyFindings(receipt) {
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) return ["expected receipt object"];
  const failures = [];
  const text = (value, where) => {
    for (const rule of privateTextFindings(value)) failures.push(`${where}: ${rule}`);
  };
  // Do not echo untrusted field names: an attacker can put content in a key.
  if (Object.keys(receipt).some((field) => !FIELDS.has(field))) failures.push("unapproved receipt field");
  for (const [field, value] of Object.entries(receipt)) {
    if (!FIELDS.has(field)) continue;
    if (field === "interval") {
      if (!value || typeof value !== "object" || Array.isArray(value) ||
          Object.keys(value).some((key) => !["start", "end"].includes(key))) {
        failures.push("interval: expected start/end object");
      } else {
        for (const key of ["start", "end"]) text(value[key], `interval.${key}`);
      }
    } else if (field === "token_components") {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        failures.push("token_components: expected object");
      } else {
        if (Object.keys(value).some((key) => !TOKEN_COMPONENT_FIELDS.has(key))) {
          failures.push("token_components: unapproved field");
        }
        for (const [key, counter] of Object.entries(value)) {
          if (!TOKEN_COMPONENT_FIELDS.has(key)) continue;
          if (typeof counter !== "number" || !Number.isSafeInteger(counter) || counter < 0) {
            failures.push("token_components: expected nonnegative safe integers");
            break;
          }
        }
      }
    } else if (field === PROVIDER_COST_FIELD) {
      // Structure only: field positions, never the amount.
      if (validateProviderReportedCost(value).length) failures.push(`${PROVIDER_COST_FIELD}: expected reviewed provider cost`);
    } else if (["models", "correlation_keys", "coverage_reasons"].includes(field)) {
      if (!Array.isArray(value)) failures.push(`${field}: expected array`);
      else for (const [index, item] of value.entries()) {
        text(item, `${field}[${index}]`);
        if (field === "correlation_keys" && !/^sha256:[a-f0-9]{64}$/.test(item)) {
          failures.push(`${field}[${index}]: expected SHA-256 identity`);
        }
      }
    } else if (!["schema_version", "tokens", "calls"].includes(field)) {
      text(value, field);
    } else if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
      failures.push(`${field}: expected nonnegative safe integer`);
    }
  }
  if (typeof receipt.provenance !== "string" || receipt.provenance.length > 500) {
    failures.push("provenance: expected text of at most 500 characters");
  }
  return failures;
}
