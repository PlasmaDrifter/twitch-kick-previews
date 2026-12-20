(() => {
  const NON_CHANNEL_PATHS = new Set([
    "categories", "following", "browse", "search", "video", "videos",
    "terms-of-service", "privacy-policy", "community-guidelines",
    "dmca", "support", "about", "press", "careers", "login", "signup",
    "help", "dashboard", "settings", "home"
  ]);

  const KICK_LINK_SELECTOR = "a[href^='/'], a[href^='https://kick.com/'], a[href^='https://www.kick.com/'], a[data-testid^='sidebar-']";
  const SIDEBAR_SCOPE_SELECTOR = "#sidebar-wrapper, [data-testid^='sidebar-'], aside, #sidebar";
  const KICK_CARD_CONTAINER_SELECTOR = ".group\\/card, [data-testid^='sidebar-']";

  const TITLE_CACHE_TTL_MS = 120000;
  const NEGATIVE_CACHE_TTL_MS = 30000;
  const MAX_TITLE_CACHE = 100;

  function extractChannelFromUrl(url) {
    if (!url) return null;
    try {
      const parsed = new URL(url, window.location.origin);
      if (parsed.hostname !== "kick.com" && !parsed.hostname.endsWith(".kick.com")) return null;
      const parts = parsed.pathname.split("/").filter(Boolean);
      if (parts.length === 1) {
        const channel = parts[0].toLowerCase();
        if (!NON_CHANNEL_PATHS.has(channel) && /^[a-zA-Z0-9_\-\.]{3,30}$/.test(channel)) {
          return channel;
        }
      }
    } catch (_) {}
    return null;
  }

  function isKickSidebarOffline(link) {
    const sidebarItem = link.closest("#sidebar-wrapper a, [data-testid^='sidebar-']");
    if (!sidebarItem) return false;
    if (sidebarItem.querySelector("[data-testid*='offline']")) return true;
    const labels = sidebarItem.querySelectorAll("span, p, div");
    for (let i = 0; i < labels.length; i++) {
      const el = labels[i];
      if (el.children.length === 0 && (el.textContent || "").trim().toLowerCase() === "offline") {
        return true;
      }
    }
    return false;
  }

  const kickTitleCache = new Map();
  const inFlightTitles = new Map();

  function getCachedTitle(channel) {
    const cached = kickTitleCache.get(channel);
    if (!cached) return null;
    const ttl = cached.title ? TITLE_CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS;
    if (Date.now() - cached.time < ttl) {
      return cached.title;
    }
    kickTitleCache.delete(channel);
    return null;
  }

  function setCachedTitle(channel, title) {
    if (kickTitleCache.has(channel)) {
      kickTitleCache.delete(channel);
    } else if (kickTitleCache.size >= MAX_TITLE_CACHE) {
      const oldestKey = kickTitleCache.keys().next().value;
      if (oldestKey !== undefined) kickTitleCache.delete(oldestKey);
    }
    kickTitleCache.set(channel, { title, time: Date.now() });
  }

  async function fetchKickStreamTitle(channel) {
    const cached = getCachedTitle(channel);
    if (cached !== null) return cached;

    if (inFlightTitles.has(channel)) {
      return inFlightTitles.get(channel);
    }

    const promise = (async () => {
      try {
        const res = await fetch(`https://kick.com/api/v2/channels/${encodeURIComponent(channel)}`);
        if (!res.ok) {
          setCachedTitle(channel, "");
          return "";
        }
        const data = await res.json();
        const title = data?.livestream?.session_title || "";
        setCachedTitle(channel, title);
        return title;
      } catch (_) {
        setCachedTitle(channel, "");
        return "";
      } finally {
        inFlightTitles.delete(channel);
      }
    })();

    inFlightTitles.set(channel, promise);
    return promise;
  }

  function getValidRect(el) {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return (r && r.width > 0 && r.height > 0) ? r : null;
  }

  let activeTarget = null;

  document.addEventListener("mouseover", (event) => {
    const target = event.target;
    if (!target || typeof target.closest !== "function") return;
    if (target.closest(".sp-window")) return;

    const core = window.StreamPreviewCore;
    if (!core || !core.config || !core.config.enabledKick) return;

    const targetLink = target.closest(KICK_LINK_SELECTOR);
    if (!targetLink || targetLink === activeTarget) return;

    const inSidebar = targetLink.closest(SIDEBAR_SCOPE_SELECTOR);
    if (core.config.sidebarOnly && !inSidebar) return;

    if (isKickSidebarOffline(targetLink)) return;

    const isStreamContainer = inSidebar ||
      targetLink.closest(".group\\/card, [class*='stream'], [class*='card']") ||
      targetLink.querySelector("img, video");
    if (!isStreamContainer) return;

    const channel = extractChannelFromUrl(targetLink.href);
    if (!channel) return;

    activeTarget = targetLink;

    // Resolve individual card/row element (never measure the entire sidebar container)
    const cardEl = targetLink.closest(KICK_CARD_CONTAINER_SELECTOR) || targetLink;

    let rect = getValidRect(cardEl) ||
      getValidRect(targetLink) ||
      getValidRect(targetLink.firstElementChild);

    if (!rect) {
      rect = {
        left: event.clientX - 16,
        right: event.clientX + 16,
        top: event.clientY - 16,
        bottom: event.clientY + 16,
        width: 32,
        height: 32
      };
    }

    let streamTitle = "";
    let hasExactLiveTitle = false;

    const liveTitleEl = cardEl.querySelector('[data-testid="livestream-title"]');
    if (liveTitleEl) {
      streamTitle = (liveTitleEl.getAttribute("title") || liveTitleEl.textContent || "").trim();
      if (streamTitle) hasExactLiveTitle = true;
    }

    if (!streamTitle && cardEl !== targetLink) {
      const titleEl = cardEl.querySelector(
        "span[title]:not([class*='viewer']):not([class*='badge']), a[title]:not([href*='/video']):not([href*='/category']):not([href*='/profile']), h3, h4"
      );
      if (titleEl) {
        const candidate = (titleEl.getAttribute("title") || titleEl.textContent || "").trim();
        if (candidate && !/^\d+([,\.]\d+)?[kK]?(\s*viewers?)?$/i.test(candidate)) {
          streamTitle = candidate;
        }
      }
    }

    if (!streamTitle) {
      const linkTitle = (targetLink.getAttribute("title") || targetLink.getAttribute("aria-label") || "").trim();
      if (linkTitle && !/^\d+([,\.]\d+)?[kK]?(\s*viewers?)?$/i.test(linkTitle)) {
        streamTitle = linkTitle;
      }
    }

    if (streamTitle) {
      if (/^\d+([,\.]\d+)?[kK]?(\s*viewers?)?$/i.test(streamTitle)) {
        streamTitle = "";
      } else {
        const normTitle = streamTitle.toLowerCase().replace(/[^a-z0-9]/g, "");
        const normChannel = channel.toLowerCase().replace(/[^a-z0-9]/g, "");
        if (normTitle === normChannel) {
          streamTitle = "";
        }
      }
    }

    const cachedTitle = getCachedTitle(channel);
    const initialTitle = cachedTitle || streamTitle;
    const needsLiveTitle = cachedTitle === null && (!!inSidebar || !hasExactLiveTitle);

    core.requestPreview("kick", channel, rect, initialTitle, needsLiveTitle ? () => {
      fetchKickStreamTitle(channel).then((liveTitle) => {
        if (liveTitle && liveTitle !== initialTitle && window.StreamPreviewCore) {
          window.StreamPreviewCore.updateStreamTitle("kick", channel, liveTitle);
        }
      }).catch(() => {});
    } : null);
  }, { passive: true });

  document.addEventListener("mouseout", (event) => {
    if (!activeTarget) return;

    const related = event.relatedTarget;
    if (related && related.nodeType && activeTarget.contains(related)) return;

    if (related && typeof related.closest === "function" && related.closest(".sp-window")) {
      activeTarget = null;
      return;
    }

    activeTarget = null;
    if (window.StreamPreviewCore) {
      window.StreamPreviewCore.scheduleHide();
    }
  }, { passive: true });

  const clearTargetOnOutsideClick = (event) => {
    if (event.target && typeof event.target.closest === "function" && event.target.closest(".sp-window")) return;
    activeTarget = null;
  };
  document.addEventListener("click", clearTargetOnOutsideClick, { capture: true });
  document.addEventListener("auxclick", clearTargetOnOutsideClick, { capture: true });
})();
