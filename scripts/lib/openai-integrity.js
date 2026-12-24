import { localIdentity } from "./local-identity.js";
import { acquireProcessLease } from "./process-lease.js";

export const OPENAI_SOURCES = new Set(["codex", "chatgpt", "openai_api"]);

export const safeAlias = (value, fallback) => {
  const normalized = String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return normalized || fallback;
};
export const machineAlias = () => {
  if (process.env.TOKEN_DASHBOARD_MACHINE_ALIAS) {
    return safeAlias(process.env.TOKEN_DASHBOARD_MACHINE_ALIAS, "machine");
  }
  return localIdentity().machine_alias;
};

export const accountAlias = (provider = "openai") =>
  safeAlias(
    process.env[`${provider.toUpperCase()}_ACCOUNT_ALIAS`] ??
      process.env.TOKEN_DASHBOARD_ACCOUNT_ALIAS,
    "primary"
  );

export { atomicWriteText } from "./private-file.js";

export const acquireOpenAILock = async (
  lockDir = "scratch/openai-refresh.lock"
) => {
  const lease = await acquireProcessLease(lockDir, { label: "OpenAI refresh" });
  const release = lease.release;
  release.lease = lease;
  return release;
};
