(() => {
  const NON_CHANNEL_PATHS = new Set([
    "directory", "videos", "p", "downloads", "search", "settings",
    "subscriptions", "inventory", "drops", "messages", "friends",
    "turbo", "prime", "wallet", "login", "signup", "team", "popout",
    "jobs", "legal", "following", "browse", "moderator", "store",
    "bits", "gifts", "security", "user", "u", "clip", "clips",
    "schedule", "about", "broadcast", "dashboard", "extensions",
    "creatorcamp", "embed"
  ]);

  const CARD_SELECTORS = [
    'a[data-a-target="preview-card-image-link"]',
    'a[data-a-target="preview-card-title-link"]',
    'a[data-a-target="preview-card-channel-link"]',
    'a.side-nav-card__link',
    'a.side-nav-card',
    'a[data-a-target="side-nav-card-link"]',
    'a[data-test-selector="followed-channel"]',
    'a[data-test-selector="recommended-channel"]',
    'a[data-a-target="search-result-live-channel__link"]'
  ].join(",");

  const SIDEBAR_SCOPE_SELECTOR = [
    '[data-test-selector="followed-channel"]',
    ".side-nav-card",
    '[data-a-target="side-nav-card"]',
    '[data-test-selector="side-nav"]',
    'nav[aria-label*="Followed"]',
    "#side-nav",
    ".side-nav"
  ].join(",");

  const SIDEBAR_CARD_SELECTOR = '[data-test-selector="followed-channel"], .side-nav-card, [data-a-target="side-nav-card"]';

  const TITLE_CACHE_TTL_MS = 120000;
  const NEGATIVE_CACHE_TTL_MS = 30000;
  const MAX_TITLE_CACHE = 100;

  function extractChannelFromUrl(url) {
    if (!url) return null;
    try {
      const parsed = new URL(url, window.location.origin);
      if (parsed.hostname !== "twitch.tv" && !parsed.hostname.endsWith(".twitch.tv")) return null;
      const parts = parsed.pathname.split("/").filter(Boolean);
      if (parts.length === 1) {
        const channel = parts[0].toLowerCase();
        if (!NON_CHANNEL_PATHS.has(channel) && /^[a-zA-Z0-9_]{3,25}$/.test(channel)) {
          return channel;
        }
      }
    } catch (_) {}
    return null;
  }

  function isSidebarOffline(link) {
    const sideCard = link.closest(SIDEBAR_CARD_SELECTOR);
    if (!sideCard) return false;
    if (sideCard.querySelector(".side-nav-card__avatar--offline, [data-a-target='side-nav-offline-channel']")) {
      return true;
    }
    const liveStatus = sideCard.querySelector(".side-nav-card__live-status, [data-a-target='side-nav-live-status']");
    if (liveStatus) {
      return (liveStatus.textContent || "").trim().toLowerCase() === "offline";
    }
    const labels = sideCard.querySelectorAll("span, p");
    for (let i = 0; i < labels.length; i++) {
      if (labels[i].children.length === 0 && /^offline(?:\s*,.*)?$/i.test((labels[i].textContent || "").trim())) {
        return true;
      }
    }
    return false;
  }

  const titleCache = new Map();
  const inFlightTitles = new Map();

  function getCachedTitle(channel) {
    const cached = titleCache.get(channel);
    if (!cached) return null;
    const ttl = cached.title ? TITLE_CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS;
    if (Date.now() - cached.time < ttl) {
      return cached.title;
    }
    titleCache.delete(channel);
    return null;
  }

  function setCachedTitle(channel, title) {
    if (titleCache.has(channel)) {
      titleCache.delete(channel);
    } else if (titleCache.size >= MAX_TITLE_CACHE) {
      const oldestKey = titleCache.keys().next().value;
      if (oldestKey !== undefined) titleCache.delete(oldestKey);
    }
    titleCache.set(channel, { title, time: Date.now() });
  }

  async function fetchTwitchStreamTitle(channel) {
    const cached = getCachedTitle(channel);
    if (cached !== null) return cached;

    if (inFlightTitles.has(channel)) {
      return inFlightTitles.get(channel);
    }

    const promise = (async () => {
      try {
        const res = await fetch("https://gql.twitch.tv/gql", {
          method: "POST",
          headers: {
            "Client-Id": "kimne78kx3ncx6brgo4mv6wki5h1ko",
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            query: "query($login: String!) { user(login: $login) { stream { title } } }",
            variables: { login: channel }
          })
        });
        if (!res.ok) {
          setCachedTitle(channel, "");
          return "";
        }
        const data = await res.json();
        const title = data?.data?.user?.stream?.title || "";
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

  function extractSidebarSubtitle(sideCard, channel) {
    const gameEl = sideCard.querySelector('[data-a-target="side-nav-game-title"], .side-nav-card__metadata p');
    if (gameEl) {
      const candidate = (gameEl.textContent || "").trim();
      if (candidate && candidate.toLowerCase() !== channel.toLowerCase()) {
        return candidate;
      }
    }

    const candidates = sideCard.querySelectorAll("p, span");
    for (let i = 0; i < candidates.length; i++) {
      const el = candidates[i];
      if (el.children.length > 0) continue;
      const text = (el.textContent || "").trim();
      if (!text) continue;
      if (text.toLowerCase() === channel.toLowerCase()) continue;
      if (/^(live|\d+(\.\d+)?[kK]?(\s*viewers)?|hype\s+train.*|use\s+the\s+right\s+arrow.*)$/i.test(text)) continue;
      return text.replace(/^live,\s*/i, "");
    }
    return "";
  }

  let activeTarget = null;

  document.addEventListener("mouseover", (event) => {
    const target = event.target;
    if (!target || typeof target.closest !== "function") return;
    if (target.closest(".sp-window")) return;

    const core = window.StreamPreviewCore;
    if (!core || !core.config || !core.config.enabledTwitch) return;

    const targetLink = target.closest(CARD_SELECTORS);
    if (!targetLink || targetLink === activeTarget) return;

    const inSidebar = targetLink.closest(SIDEBAR_SCOPE_SELECTOR);
    if (core.config.sidebarOnly && !inSidebar) return;

    if (isSidebarOffline(targetLink)) return;

    const channel = extractChannelFromUrl(targetLink.href);
    if (!channel) return;

    activeTarget = targetLink;

    const sideCard = targetLink.closest(SIDEBAR_CARD_SELECTOR);
    let cardContainer = null;
    if (!sideCard) {
      cardContainer = targetLink.closest(
        'article, [data-target="directory-card"], [data-a-target="preview-card"], .tw-tower > div, [data-target="directory-page__card-container"]'
      );
      if (!cardContainer) {
        let cur = targetLink.parentElement;
        for (let i = 0; i < 8 && cur; i++) {
          if (cur.querySelector('[data-a-target="stream-title"], [data-a-target="preview-card-title-link"], h3')) {
            cardContainer = cur;
            break;
          }
          cur = cur.parentElement;
        }
      }
    }

    let rect = getValidRect(sideCard || cardContainer) ||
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
    if (sideCard) {
      streamTitle = extractSidebarSubtitle(sideCard, channel);
    }

    if (!streamTitle) {
      const targetTitle = (targetLink.getAttribute("title") || targetLink.getAttribute("aria-label") || "").trim();
      if (targetTitle && targetTitle.toLowerCase() !== channel.toLowerCase()) {
        streamTitle = targetTitle;
      }
    }

    if (!streamTitle && cardContainer) {
      const titleElem = cardContainer.querySelector('[data-a-target="stream-title"], a[data-a-target="preview-card-title-link"], h3');
      if (titleElem) {
        streamTitle = (titleElem.getAttribute("title") || titleElem.textContent || "").trim();
      }
    }

    if (streamTitle) {
      const normTitle = streamTitle.toLowerCase().replace(/[^a-z0-9]/g, "");
      const normChannel = channel.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (normTitle === normChannel) {
        streamTitle = "";
      }
    }

    const cachedTitle = getCachedTitle(channel);
    const initialTitle = cachedTitle || streamTitle;
    const needsLiveTitle = cachedTitle === null && (!!inSidebar || !streamTitle);

    core.requestPreview("twitch", channel, rect, initialTitle, needsLiveTitle ? () => {
      fetchTwitchStreamTitle(channel).then((liveTitle) => {
        if (liveTitle && liveTitle !== initialTitle && window.StreamPreviewCore) {
          window.StreamPreviewCore.updateStreamTitle("twitch", channel, liveTitle);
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
