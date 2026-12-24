// The one way a shipped script sends an admin key with fetch.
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
