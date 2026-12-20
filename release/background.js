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
  const activeControllers = new Map();
  let lastWinningProfile = "";

  function isValidProfileKey(value) {
    return typeof value === "string" && value.length > 0 && value.length <= 80 && /^[a-z0-9_:\-/()]+$/i.test(value);
  }

  function abortEntry(id) {
    const entry = activeControllers.get(id);
    if (!entry) return;
    activeControllers.delete(id);
    clearTimeout(entry.timer);
    try {
      entry.controller.abort();
    } catch (_) {}
  }

  function abortScope(scope) {
    if (!scope || typeof scope !== "string") return;
    for (const [id, entry] of activeControllers.entries()) {
      if (entry.scope === scope) {
        abortEntry(id);
      }
    }
  }

  if (runtimeApi && runtimeApi.onMessage) {
    runtimeApi.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || typeof message !== "object") return false;

      if (message.type === "SP_ADBLOCK_ABORT" && message.id) {
        abortEntry(String(message.id));
        return false;
      }

      if (message.type === "SP_ADBLOCK_ABORT_SCOPE" && message.scope) {
        abortScope(String(message.scope));
        return false;
      }

      if (message.type === "SP_ADBLOCK_GET_PROFILE") {
        sendResponse({ ok: true, profile: lastWinningProfile });
        return false;
      }

      if (message.type === "SP_ADBLOCK_SET_PROFILE") {
        if (isValidProfileKey(message.profile)) {
          lastWinningProfile = message.profile;
        }
        return false;
      }

      if (message.type !== "SP_ADBLOCK_FETCH") return false;
      const url = String(message.url || "");
      if (!ALLOWED_ADBLOCK_URL.test(url)) {
        sendResponse({ ok: false, status: 0, error: "Blocked URL" });
        return false;
      }

      const reqId = message.id ? String(message.id) : "";
      const scope = message.scope ? String(message.scope) : "";
      const controller = new AbortController();
      const timeoutMs = Math.min(Math.max(Number(message.timeout) || 2600, 400), 6000);
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      if (reqId) {
        abortEntry(reqId);
        activeControllers.set(reqId, { controller, timer, scope });
      }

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
          if (reqId && activeControllers.get(reqId)?.controller === controller) {
            activeControllers.delete(reqId);
          }
        });

      return true;
    });
  }
})();
