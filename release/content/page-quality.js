(() => {
  const currentScript = document.currentScript;
  let lastAppliedQuality = null;
  let pendingQuality = (currentScript && currentScript.dataset && currentScript.dataset.quality) || null;
  let cachedPlayer = null;
  let retryTimer = null;
  let retryCount = 0;

  function isValidPlayer(player) {
    return !!(player && typeof player.setQuality === "function" && typeof player.getQualities === "function");
  }

  function findPlayerInFiber(el) {
    if (!el) return null;
    const keys = Object.keys(el);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (
        key.startsWith("__reactFiber$") ||
        key.startsWith("__reactProps$") ||
        key.startsWith("__reactInternalInstance$")
      ) {
        let fiber = el[key];
        while (fiber) {
          const props = fiber.pendingProps || fiber.memoizedProps;
          if (props) {
            if (isValidPlayer(props.mediaPlayerInstance)) {
              return props.mediaPlayerInstance;
            }
            if (isValidPlayer(props.player)) {
              return props.player;
            }
          }
          fiber = fiber.return;
        }
      }
    }
    return null;
  }

  function getPlayerInstance() {
    try {
      if (isValidPlayer(cachedPlayer)) {
        return cachedPlayer;
      }

      // Walk React fibers from <video> up first (fastest path)
      const video = document.querySelector("video");
      let found = findPlayerInFiber(video);
      if (found) {
        cachedPlayer = found;
        return found;
      }

      // Fallback to bounded player container elements instead of scanning all document nodes
      const fallbacks = document.querySelectorAll('[data-a-target="video-player"], .video-player, #root');
      for (let i = 0; i < fallbacks.length; i++) {
        found = findPlayerInFiber(fallbacks[i]);
        if (found) {
          cachedPlayer = found;
          return found;
        }
      }
    } catch (_) {}
    return null;
  }

  function parseResolution(label) {
    if (!label) return 0;
    const s = String(label).toLowerCase();
    if (s === "chunked" || s.includes("source")) return 9999;
    const match = s.match(/(\d+)p?/);
    return match ? parseInt(match[1], 10) : 0;
  }

  function applyStreamQuality(targetQ, force = false) {
    if (!targetQ) return true;

    if (targetQ === "auto") {
      if (!force && (!lastAppliedQuality || lastAppliedQuality === "auto")) {
        return true;
      }
      try {
        const player = getPlayerInstance();
        if (!player) return false;
        if (typeof player.setAutoQualityMode === "function") {
          player.setAutoQualityMode(true);
        }
        lastAppliedQuality = "auto";
        window.postMessage({ type: "SP_PAGE_QUALITY_SET", quality: "auto" }, "*");
        return true;
      } catch (_) {}
      return false;
    }

    if (!force && lastAppliedQuality === targetQ) return true;

    try {
      const player = getPlayerInstance();
      if (!player) return false;

      const qualities = player.getQualities ? player.getQualities() : [];
      if (!qualities || !qualities.length) return false;

      let currentQ = null;
      try {
        if (typeof player.getQuality === "function") {
          currentQ = player.getQuality();
        }
      } catch (_) {}

      const targetRes = parseResolution(targetQ);
      let bestQuality = null;

      if (targetRes >= 9999) {
        bestQuality = qualities.find((q) => {
          const group = (q.group || q.name || "").toLowerCase();
          return group === "chunked" || group.includes("source");
        }) || qualities[0];
      } else {
        let closest = null;
        let minDiff = Infinity;
        for (let i = 0; i < qualities.length; i++) {
          const q = qualities[i];
          const res = parseResolution(q.group || q.name);
          if (res > 0) {
            const diff = Math.abs(res - targetRes);
            if (diff < minDiff) {
              minDiff = diff;
              closest = q;
            }
          }
        }
        bestQuality = closest || qualities[qualities.length - 1];
      }

      if (bestQuality) {
        if (typeof player.setAutoQualityMode === "function") {
          player.setAutoQualityMode(false);
        }

        const isAuto = typeof player.isAutoQualityMode === "function" ? player.isAutoQualityMode() : false;
        if (!isAuto && currentQ && (currentQ === bestQuality || (currentQ.group && bestQuality.group && currentQ.group === bestQuality.group))) {
          lastAppliedQuality = targetQ;
          const qName = bestQuality.group || bestQuality.name || (targetRes >= 9999 ? "Source" : targetQ);
          window.postMessage({ type: "SP_PAGE_QUALITY_SET", quality: qName }, "*");
          return true;
        }

        player.setQuality(bestQuality);
        lastAppliedQuality = targetQ;
        const qName = bestQuality.group || bestQuality.name || (targetRes >= 9999 ? "Source" : targetQ);
        window.postMessage({ type: "SP_PAGE_QUALITY_SET", quality: qName }, "*");
        return true;
      }
    } catch (_) {}
    return false;
  }

  function scheduleQualityRetry(targetQ, force = false) {
    if (retryTimer) clearTimeout(retryTimer);
    retryCount = 0;
    const attempt = () => {
      retryCount++;
      if (applyStreamQuality(targetQ, force) || retryCount >= 6) {
        retryTimer = null;
        return;
      }
      retryTimer = setTimeout(attempt, 350);
    };
    retryTimer = setTimeout(attempt, 350);
  }

  let earlyCheckInterval = null;
  function stopEarlyChecks() {
    if (earlyCheckInterval) {
      clearInterval(earlyCheckInterval);
      earlyCheckInterval = null;
    }
  }

  window.addEventListener("message", (e) => {
    if (e.source !== window || !e.data || typeof e.data !== "object") return;
    if (e.data.type === "SP_PAGE_SET_QUALITY") {
      const q = typeof e.data.targetQuality === "string" ? e.data.targetQuality : null;
      const force = !!e.data.force;
      if (q) {
        pendingQuality = q;
        if (q === "auto") {
          stopEarlyChecks();
        }
        if (!applyStreamQuality(q, force)) {
          scheduleQualityRetry(q, force);
        }
      }
    }
  });

  if (pendingQuality && pendingQuality !== "auto") {
    const alreadyReady = (document.querySelector("video") || document.getElementById("root")) &&
      applyStreamQuality(pendingQuality);
    if (!alreadyReady) {
      let earlyCheckCount = 0;
      earlyCheckInterval = setInterval(() => {
        earlyCheckCount++;
        const currentTarget = pendingQuality;
        if (currentTarget && currentTarget !== "auto") {
          // Avoid fiber scanning until React root or video element is mounted
          if (document.querySelector("video") || document.getElementById("root")) {
            if (applyStreamQuality(currentTarget)) {
              stopEarlyChecks();
              return;
            }
          }
        } else {
          stopEarlyChecks();
          return;
        }
        if (earlyCheckCount >= 50) {
          stopEarlyChecks();
        }
      }, 100);
    }
  }

  window.postMessage({ type: "SP_PAGE_CONTROLLER_READY" }, "*");
})();
