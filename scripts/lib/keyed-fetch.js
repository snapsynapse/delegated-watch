// The one way a shipped script sends an admin key with fetch, and the one rule
// for where any key may be sent.
//
// fetch follows redirects by default and strips only Authorization when a
// redirect leaves the origin. A custom header such as x-api-key is forwarded
// to whatever host the redirect names, so a redirected request hands the key
// to that host. No usage endpoint these scripts read needs a redirect, so one
// is refused before a second request is made.

export const REDIRECT_REFUSED = "REDIRECT_REFUSED";

export const keyedFetch = async (url, options = {}) => {
  const response = await fetch(url, { ...options, redirect: "manual" });
  const redirected = response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400);
  if (!redirected) return response;
  // Shaped like a transport error, so each caller's existing classification
  // reports it as failed, never as unreachable. The target is not named: a
  // Location header is untrusted text.
  await response.body?.cancel();
  const error = new Error("redirect refused; the key was not forwarded");
  error.cause = { code: REDIRECT_REFUSED };
  throw error;
};

const isLoopback = (hostname) =>
  hostname === "localhost" || hostname === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(hostname);

// A key travels over TLS, or stays on this machine.
export const isKeySafeUrl = (value) => {
  const url = new URL(value);
  return url.protocol === "https:" || (url.protocol === "http:" && isLoopback(url.hostname));
};

// The provider's own endpoint, or an override of it. An override exists so a
// test can stand in for the provider on loopback, so that is all it can do: a
// variable set by accident or by someone else cannot send an admin key away.
export const keyedEndpoint = (variable, official) => {
  const override = process.env[variable];
  if (!override) return official;
  let url;
  try {
    url = new URL(override);
  } catch {
    throw new Error(`${variable} is not a valid URL`);
  }
  if ((url.protocol === "http:" || url.protocol === "https:") && isLoopback(url.hostname)) return override;
  if (url.origin === new URL(official).origin) return override;
  throw new Error(`${variable} may only name ${new URL(official).origin} or this machine, because an admin key is sent there`);
};

// A provider's error type and code, never its message, which can echo a masked
// key or the request.
export const errorIdentity = async (response) => {
  try {
    const error = (await response.json())?.error ?? {};
    return [error.type, error.code].filter((part) => typeof part === "string" && /^[\w.-]{1,64}$/.test(part)).join(", ");
  } catch (error) { // honesty-ok: the parse error's name is reported; its message can echo the body, which can echo the key.
    // A non-JSON error body still has its HTTP status, which is reported.
    return `error body not JSON (${error.name})`;
  }
};
