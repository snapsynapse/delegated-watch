import test from "node:test";
import assert from "node:assert/strict";
import { privateTextFindings, receiptPrivacyFindings } from "../scripts/lib/receipt-privacy.js";

const receipt = () => ({ date: "2026-01-01", source: "local_model", tokens: 123,
  calls: 2, fidelity: "exact", origin: "machine/example", provenance: "Native response counters" });

test("privacy accepts scrubbed legacy and v2 receipt metadata", () => {
  assert.deepEqual(receiptPrivacyFindings(receipt()), []);
  assert.deepEqual(privateTextFindings("transcript counters: <synthetic>"), []);
  assert.deepEqual(receiptPrivacyFindings({ ...receipt(), schema_version: 2,
    provider: "example", surface: "api", account_alias: "primary", authority: "provider",
    interval: { start: "2026-01-01", end: "2026-01-01" }, snapshot_key: "example:request-1",
    models: ["example/model"], correlation_keys: [`sha256:${"a".repeat(64)}`],
    coverage: "incomplete", coverage_reasons: ["copied_fork_parent_missing"],
    token_components: {
      schema_version: 1,
      input_tokens: 100,
      cached_input_tokens: 40,
      output_tokens: 20,
      reasoning_tokens: 0
    } }), []);
});

test("every source and nested metadata field is checked without echoing secrets", () => {
  for (const source of ["claude_code", "perplexity_api", "gemma_local", "new_provider"]) {
    const secret = `pplx-${"x".repeat(32)}`;
    const findings = receiptPrivacyFindings({ ...receipt(), source, models: [secret] });
    assert(findings.some((finding) => finding.includes("secret-like")));
    assert(!JSON.stringify(findings).includes(secret));
  }
  assert(receiptPrivacyFindings({ ...receipt(), interval: { start: "2026-01-01", end: "2026-01-01", prompt: "hidden" } }).length);
  const contentKey = "private conversation content";
  const findings = receiptPrivacyFindings({ ...receipt(), [contentKey]: "hidden" });
  assert.deepEqual(findings, ["unapproved receipt field"]);
  assert(!JSON.stringify(findings).includes(contentKey));
});

test("metadata rejects content-bearing shapes and unhashed correlation keys", () => {
  for (const extra of [{ models: [{ prompt: "secret" }] }, { correlation_keys: ["raw-request"] },
    { tokens: { prompt: "secret" } }, { provenance: null }, { interval: [] },
    { token_components: { schema_version: 1, input_tokens: { prompt: "secret" } } },
    { token_components: { schema_version: 1, input_tokens: 10, prompt: "hidden" } }]) {
    assert(receiptPrivacyFindings({ ...receipt(), ...extra }).length);
  }
  for (const text of ["/home/example/private", "C:\\Users\\example\\private", "https://example.org/private", "Bearer secret", "person@example.org", "<script>alert(1)</script>"]) {
    assert(privateTextFindings(text).length);
  }
});

test("a Bearer template placeholder is not a credential, but any literal token is", () => {
  const rule = (text) => privateTextFindings(text).some((finding) => /authorization header/.test(JSON.stringify(finding)));
  assert.equal(rule("Authorization: `Bearer ${adminKey}`"), false);
  for (const text of ["Bearer secret", "Authorization: Bearer abc123", "bearer $TOKEN", "Bearer {token}"]) {
    assert.equal(rule(text), true, text);
  }
});

test("credentials from the providers and tools in use are recognized, and ordinary labels are not", () => {
  const x = (count) => "x".repeat(count);
  const upper = (count) => "X".repeat(count);
  const jwt = [`eyJ${x(12)}`, `eyJ${x(12)}`, x(20)].join(".");
  for (const secret of [
    ...["ghp_", "gho_", "ghs_", "ghu_", "ghr_", "github_pat_", "glpat-", "gsk_", "xai-", "hf_", "xoxb-", "xoxp-", "xapp-", "sk-ant-", "sk-proj-"].map((prefix) => prefix + x(20)),
    `AKIA${upper(16)}`, `ASIA${upper(16)}`, `AIza${x(35)}`, jwt
  ]) {
    assert.deepEqual(privateTextFindings(`key ${secret} end`), ["secret-like token"], secret.slice(0, 6));
  }
  assert.deepEqual(privateTextFindings(["-----BEGIN RSA PRIVATE", "KEY-----"].join(" ")), ["private key"]);
  assert.deepEqual(privateTextFindings(["-----BEGIN PRIVATE", "KEY-----"].join(" ")), ["private key"]);
  for (const label of ["claude-opus-5-6", "xai/grok-4", "task-force-planning-notes-2026", "machine-0a1b2c3d4e/profile-a1b2c3", "perplexity/sonar", "asia-pacific"]) {
    assert.deepEqual(privateTextFindings(label), [], label);
  }
});
