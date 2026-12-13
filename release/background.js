(() => {
  const runtimeApi = (typeof browser !== "undefined" && browser.runtime)
    ? browser.runtime
    : (typeof chrome !== "undefined" && chrome.runtime ? chrome.runtime : null);

  try {
    const actionApi = (typeof browser !== "undefined" && (browser.browserAction || browser.action))
      ? (browser.browserAction || browser.action)
      : (typeof chrome !== "undefined" ? (chrome.browserAction || chrome.action) : null);
    if (actionApi && actionApi.setIcon) {
      Promise.resolve(
        actionApi.setIcon({
          path: {
            "16": "icons/icon-16.png",
            "32": "icons/icon-32.png",
            "48": "icons/icon-48.png"
          }
        })
      ).catch(() => {});
    }
  } catch (_) {}

  const ALLOWED_ADBLOCK_URL = /^https:\/\/(gql\.twitch\.tv|usher\.ttvnw\.net|[^/]+\.ttvnw\.net)\//i;

  if (runtimeApi && runtimeApi.onMessage) {
    runtimeApi.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || message.type !== "SP_ADBLOCK_FETCH") return false;
      const url = String(message.url || "");
      if (!ALLOWED_ADBLOCK_URL.test(url)) {
        sendResponse({ ok: false, status: 0, error: "Blocked URL" });
        return false;
      }

      const controller = new AbortController();
      const timeoutMs = Math.min(Math.max(Number(message.timeout) || 3200, 500), 8000);
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      fetch(url, {
        method: message.method === "POST" ? "POST" : "GET",
        headers: message.headers && typeof message.headers === "object" ? message.headers : {},
        body: message.body || undefined,
        credentials: "omit",
        cache: "no-store",
        signal: controller.signal
      })
        .then(async (res) => {
          const text = await res.text();
          sendResponse({ ok: res.ok, status: res.status, text });
        })
        .catch((err) => {
          sendResponse({ ok: false, status: 0, error: (err && err.message) || "Fetch failed" });
        })
        .finally(() => {
          clearTimeout(timer);
        });

      return true;
    });
  }
})();
