(() => {
  "use strict";

  const runtimeApi = (typeof browser !== "undefined" && browser.runtime)
    ? browser.runtime
    : (typeof chrome !== "undefined" && chrome.runtime ? chrome.runtime : null);

  const video = document.getElementById("video");
  const statusEl = document.getElementById("status");

  const TWITCH_GQL_URL = "https://gql.twitch.tv/gql";
  const TWITCH_GQL_QUERY_TYPED =
    'query PlaybackAccessToken_Template($login: String!, $playerType: String!, $platform: String!) {' +
    '  streamPlaybackAccessToken(channelName: $login, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) {' +
    '    value signature' +
    '  }' +
    '}';

  const TWITCH_PROFILES = [
    { key: "web-frontpage:frontpage/web", clientId: "kimne78kx3ncx6brgo4mv6wki5h1ko", platform: "web", playerType: "frontpage", allowSource: true },
    { key: "web-mobile:mobile_web/web", clientId: "kimne78kx3ncx6brgo4mv6wki5h1ko", platform: "web", playerType: "mobile_web", allowSource: true },
    { key: "web-channel-home:channel_home_live/web", clientId: "kimne78kx3ncx6brgo4mv6wki5h1ko", platform: "web", playerType: "channel_home_live", allowSource: true },
    { key: "ps4:site/ps4", clientId: "kimne78kx3ncx6brgo4mv6wki5h1ko", platform: "ps4", playerType: "site", allowSource: true },
    { key: "android-mobile-feed:mobile_feed/android", clientId: "kd1unb4b3q4t58fwlpcbzcbnm76a8fp", platform: "android", playerType: "mobile_feed", allowSource: true },
    { key: "web-thunderdome:thunderdome/web", clientId: "kimne78kx3ncx6brgo4mv6wki5h1ko", platform: "web", playerType: "thunderdome", allowSource: true },
    { key: "web-pbp-anon:picture-by-picture/web", clientId: "kimne78kx3ncx6brgo4mv6wki5h1ko", platform: "web", playerType: "picture-by-picture", allowSource: true },
    { key: "web-autoplay:autoplay/web(no-src)", clientId: "kimne78kx3ncx6brgo4mv6wki5h1ko", platform: "web", playerType: "autoplay", allowSource: false }
  ];

  const AD_MARKER_REGEX = /(CLASS="twitch-stitched-ad"|ID="stitched-ad|twitch-ad-quartile|X-TV-TWITCH-AD|SCTE35-OUT)/i;
  const FORWARDED_KEYS = new Set(["Escape", "m", "M", "p", "P", "t", "T", "s", "S", "1", "2", "3", "4"]);

  let sessionId = 0;
  let currentPlatform = "";
  let currentChannel = "";
  let currentMuted = true;
  let currentVolume = 0.8;
  let qualityMode = "fast";
  let isPinned = false;
  let targetQuality = "480p";
  let preferredProfileKey = "";

  let activeHls = null;
  let activeAbort = null;
  let dynamicBumpTimer = null;
  let playbackStartTime = 0;
  let firstFrameReported = false;
  let lastReportedW = 0;
  let lastReportedH = 0;
  let lastReportedLabel = "";
  let triedProfileKeys = new Set();
  let currentProfileKey = "";
  let fallbackTriggered = false;

  function sanitizeQuality(val) {
    if (!val || typeof val !== "string") return "480p";
    const cleaned = val.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (cleaned === "chunked" || cleaned === "source" || cleaned === "auto") return cleaned;
    const match = cleaned.match(/^(\d{3,4})p?$/);
    if (match) return `${match[1]}p`;
    return "480p";
  }

  function formatResolutionLabel(h) {
    if (h >= 2160) return "2160p";
    if (h >= 1440) return "1440p";
    if (h >= 1080) return "1080p";
    if (h >= 720) return "720p";
    if (h >= 480) return "480p";
    if (h >= 360) return "360p";
    return `${h}p`;
  }

  function postToParent(payload) {
    try {
      window.parent.postMessage({
        ...payload,
        platform: currentPlatform,
        channel: currentChannel
      }, "*");
    } catch (_) {}
  }

  function setStatus(text) {
    if (!statusEl) return;
    if (text) {
      statusEl.textContent = text;
      statusEl.classList.remove("hidden");
    } else {
      statusEl.textContent = "";
      statusEl.classList.add("hidden");
    }
  }

  function clearDynamicBump() {
    if (dynamicBumpTimer) {
      clearTimeout(dynamicBumpTimer);
      dynamicBumpTimer = null;
    }
  }

  function generateDeviceId() {
    const chars = "0123456789abcdefghijklmnopqrstuvwxyz";
    let id = "";
    for (let i = 0; i < 32; i++) {
      id += chars[Math.floor(Math.random() * chars.length)];
    }
    return id;
  }

  function teardownStream() {
    clearDynamicBump();
    if (activeAbort) {
      try { activeAbort.abort(); } catch (_) {}
      activeAbort = null;
    }
    if (activeHls) {
      try { activeHls.destroy(); } catch (_) {}
      activeHls = null;
    }
    video.classList.remove("visible");
    try {
      video.pause();
      video.removeAttribute("src");
      video.load();
    } catch (_) {}
    setStatus("");
    firstFrameReported = false;
    lastReportedW = 0;
    lastReportedH = 0;
    lastReportedLabel = "";
  }

  function triggerEmbedFallback(reason) {
    if (fallbackTriggered || !currentChannel || !currentPlatform) return;
    fallbackTriggered = true;
    teardownStream();
    postToParent({
      type: "PREVIEW_FALLBACK_EMBED",
      reason: String(reason || "fallback")
    });
  }

  function applyAudioState() {
    try {
      video.muted = currentMuted;
      video.volume = Math.max(0, Math.min(1, currentVolume));
      if (video.paused && video.readyState >= 2) {
        const p = video.play();
        if (p && typeof p.catch === "function") {
          p.catch(() => {
            video.muted = true;
            if (!currentMuted) {
              currentMuted = true;
              postToParent({
                type: "PREVIEW_AUDIO_STATE",
                muted: true,
                volume: currentVolume
              });
            }
            video.play().catch(() => {});
          });
        }
      }
    } catch (_) {}
  }

  function reportResolutionAndFirstFrame() {
    if (!currentChannel || !video.videoHeight) return;
    const w = video.videoWidth;
    const h = video.videoHeight;
    const label = formatResolutionLabel(h);

    if (w !== lastReportedW || h !== lastReportedH || label !== lastReportedLabel) {
      lastReportedW = w;
      lastReportedH = h;
      lastReportedLabel = label;
      postToParent({
        type: "PREVIEW_RESOLUTION_UPDATE",
        videoWidth: w,
        videoHeight: h,
        label
      });
    }

    if (!firstFrameReported && video.currentTime > 0) {
      firstFrameReported = true;
      video.classList.add("visible");
      setStatus("");
      const loadTimeMs = Math.round(performance.now() - playbackStartTime);
      const loadTimeSec = (loadTimeMs / 1000).toFixed(2);
      postToParent({
        type: "PREVIEW_FIRST_FRAME",
        loadTimeMs,
        loadTimeSec,
        label
      });

      if (currentPlatform === "twitch" && currentProfileKey) {
        preferredProfileKey = currentProfileKey;
        if (runtimeApi && typeof runtimeApi.sendMessage === "function") {
          try {
            Promise.resolve(runtimeApi.sendMessage({
              type: "SP_ADBLOCK_SET_PROFILE",
              profile: currentProfileKey
            })).catch(() => {});
          } catch (_) {}
        }
      }

      if (qualityMode === "dynamic" && !isPinned && !dynamicBumpTimer) {
        dynamicBumpTimer = setTimeout(() => {
          dynamicBumpTimer = null;
          if (!isPinned && qualityMode === "dynamic") {
            targetQuality = "chunked";
            applyQualityToHls("chunked", false);
          }
        }, 3500);
      }
    }
  }

  function pickLevelIndex(levels, desiredQuality) {
    if (!Array.isArray(levels) || levels.length === 0) return -1;
    const q = sanitizeQuality(desiredQuality);
    if (q === "auto") return -1;

    if (q === "chunked" || q === "source") {
      let bestIdx = 0;
      let bestScore = -1;
      for (let i = 0; i < levels.length; i++) {
        const h = levels[i].height || 0;
        const bw = levels[i].bitrate || 0;
        const score = h * 1e9 + bw;
        if (score > bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }
      return bestIdx;
    }

    const match = q.match(/^(\d+)p$/);
    const targetH = match ? parseInt(match[1], 10) : 480;
    let bestIdx = 0;
    let minDiff = Infinity;
    for (let i = 0; i < levels.length; i++) {
      const h = levels[i].height || 0;
      if (h <= 0) continue;
      const diff = Math.abs(h - targetH);
      if (diff < minDiff || (diff === minDiff && h <= targetH)) {
        minDiff = diff;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  function confirmLevelLabel(levelIdx) {
    if (!activeHls || !Array.isArray(activeHls.levels)) return;
    if (levelIdx < 0) {
      postToParent({ type: "PREVIEW_QUALITY_CONFIRMED", quality: "Auto" });
      return;
    }
    const level = activeHls.levels[levelIdx];
    if (!level) return;
    const label = level.height ? formatResolutionLabel(level.height) : "Ready";
    postToParent({ type: "PREVIEW_QUALITY_CONFIRMED", quality: label });
  }

  function applyQualityToHls(desiredQuality, immediate = true) {
    targetQuality = sanitizeQuality(desiredQuality);
    if (!activeHls || !Array.isArray(activeHls.levels) || activeHls.levels.length === 0) return;

    const idx = pickLevelIndex(activeHls.levels, targetQuality);
    if (idx < 0) {
      activeHls.currentLevel = -1;
      activeHls.nextLevel = -1;
      confirmLevelLabel(-1);
      return;
    }
    if (immediate) {
      activeHls.currentLevel = idx;
    } else {
      activeHls.nextLevel = idx;
    }
    activeHls.loadLevel = idx;
    confirmLevelLabel(idx);
  }

  function playlistHasAds(details) {
    if (!details) return false;
    if (details.dateRanges && typeof details.dateRanges === "object") {
      for (const key of Object.keys(details.dateRanges)) {
        const dr = details.dateRanges[key];
        const cls = (dr && dr.attr && (dr.attr.CLASS || dr.attr.ID)) || key;
        if (AD_MARKER_REGEX.test(String(cls))) return true;
      }
    }
    const frags = details.fragments || [];
    for (let i = 0; i < frags.length; i++) {
      const f = frags[i];
      if (f && f.title && /(stitched-ad|twitch-stitched-ad|Amazon)/i.test(f.title)) {
        return true;
      }
    }
    return false;
  }

  video.addEventListener("loadedmetadata", reportResolutionAndFirstFrame);
  video.addEventListener("resize", reportResolutionAndFirstFrame);
  video.addEventListener("playing", reportResolutionAndFirstFrame);
  video.addEventListener("timeupdate", () => {
    if (!firstFrameReported && video.currentTime > 0) {
      reportResolutionAndFirstFrame();
    }
  });

  if (typeof video.requestVideoFrameCallback === "function") {
    const watchFrame = () => {
      if (!firstFrameReported && currentChannel) {
        if (video.currentTime > 0 && video.videoHeight > 0) {
          reportResolutionAndFirstFrame();
        } else {
          video.requestVideoFrameCallback(watchFrame);
        }
      }
    };
    video.addEventListener("loadeddata", () => {
      if (!firstFrameReported) {
        video.requestVideoFrameCallback(watchFrame);
      }
    });
  }

  window.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (!FORWARDED_KEYS.has(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    postToParent({ type: "PREVIEW_KEY_ACTION", key: e.key });
  }, { capture: true });

  function getOrderedTwitchProfiles() {
    const ordered = TWITCH_PROFILES.slice();
    if (preferredProfileKey) {
      const idx = ordered.findIndex((p) => p.key === preferredProfileKey);
      if (idx > 0) {
        const [pref] = ordered.splice(idx, 1);
        ordered.unshift(pref);
      }
    }
    return ordered;
  }

  async function fetchTwitchPlaybackUrl(channel, profile, signal) {
    const deviceId = generateDeviceId();
    const gqlRes = await fetch(TWITCH_GQL_URL, {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      signal,
      headers: {
        "Client-ID": profile.clientId,
        "Device-ID": deviceId,
        "X-Device-Id": deviceId,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        operationName: "PlaybackAccessToken_Template",
        query: TWITCH_GQL_QUERY_TYPED,
        variables: {
          login: channel,
          playerType: profile.playerType,
          platform: profile.platform
        }
      })
    });
    if (!gqlRes.ok) {
      throw new Error(`GQL HTTP ${gqlRes.status}`);
    }
    const data = await gqlRes.json();
    const token = data && data.data && data.data.streamPlaybackAccessToken;
    if (!token || !token.value || !token.signature) {
      throw new Error("No playback token");
    }

    const params = new URLSearchParams({
      allow_source: profile.allowSource ? "true" : "false",
      allow_audio_only: "false",
      fast_bread: "true",
      player_backend: "mediaplayer",
      cdm: "wv",
      player: profile.platform === "android" ? "twitchandroid" : "twitchweb",
      supported_codecs: "h264",
      p: String(Math.floor(Math.random() * 9999999)),
      sig: token.signature,
      token: token.value
    });

    const masterUrl = `https://usher.ttvnw.net/api/channel/hls/${encodeURIComponent(channel)}.m3u8?${params.toString()}`;
    return masterUrl;
  }

  function startHlsPlayback(masterUrl, mySession, platform, channel, onAdDetected) {
    if (typeof Hls === "undefined" || !Hls.isSupported()) {
      triggerEmbedFallback("hls-unsupported");
      return;
    }

    if (activeHls) {
      try { activeHls.destroy(); } catch (_) {}
      activeHls = null;
    }

    const hls = new Hls({
      enableWorker: false,
      autoStartLoad: false,
      lowLatencyMode: false,
      maxBufferLength: 6,
      maxMaxBufferLength: 12,
      backBufferLength: 4,
      liveSyncDurationCount: 2,
      liveMaxLatencyDurationCount: 5,
      startFragPrefetch: true,
      fragLoadingMaxRetry: 2,
      manifestLoadingMaxRetry: 1,
      levelLoadingMaxRetry: 2,
      manifestLoadingTimeOut: 4000,
      levelLoadingTimeOut: 4000,
      fragLoadingTimeOut: 5000
    });
    activeHls = hls;

    hls.on(Hls.Events.MANIFEST_PARSED, (_ev, data) => {
      if (mySession !== sessionId) return;
      const levels = data && data.levels ? data.levels : hls.levels;
      const idx = pickLevelIndex(levels, targetQuality);
      if (idx >= 0) {
        hls.startLevel = idx;
        hls.currentLevel = idx;
        hls.loadLevel = idx;
        confirmLevelLabel(idx);
      } else {
        hls.startLevel = -1;
        hls.currentLevel = -1;
        confirmLevelLabel(-1);
      }
      hls.startLoad(-1);
      applyAudioState();
    });

    hls.on(Hls.Events.LEVEL_LOADED, (_ev, data) => {
      if (mySession !== sessionId) return;
      if (platform === "twitch" && data && data.details && playlistHasAds(data.details)) {
        if (typeof onAdDetected === "function") {
          onAdDetected();
        }
      }
    });

    hls.on(Hls.Events.ERROR, (_ev, data) => {
      if (mySession !== sessionId || !data || !data.fatal) return;
      const code = data.response && data.response.code ? data.response.code : 0;
      if (data.type === Hls.ErrorTypes.NETWORK_ERROR && code === 404 && !firstFrameReported) {
        // Usher returns 404 when a Twitch channel is offline
        teardownStream();
        setStatus(`${channel} is offline`);
        postToParent({ type: "PREVIEW_FRAME_READY", muted: currentMuted, volume: currentVolume });
        postToParent({ type: "PREVIEW_STATUS_READY" });
        return;
      }
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
        try {
          hls.recoverMediaError();
          return;
        } catch (_) {}
      }
      triggerEmbedFallback(data.details || "hls-fatal");
    });

    hls.attachMedia(video);
    hls.loadSource(masterUrl);
  }

  async function loadTwitchWithProfile(channel, profile, mySession, signal) {
    currentProfileKey = profile.key;
    triedProfileKeys.add(profile.key);
    const masterUrl = await fetchTwitchPlaybackUrl(channel, profile, signal);
    if (mySession !== sessionId || signal.aborted) return;

    startHlsPlayback(masterUrl, mySession, "twitch", channel, () => {
      if (mySession !== sessionId) return;
      const next = getOrderedTwitchProfiles().find((p) => !triedProfileKeys.has(p.key));
      if (next) {
        loadTwitchWithProfile(channel, next, mySession, signal).catch(() => {
          triggerEmbedFallback("twitch-ad-profile-failed");
        });
      }
    });
  }

  async function loadKickStream(channel, mySession, signal) {
    const res = await fetch(`https://kick.com/api/v2/channels/${encodeURIComponent(channel)}`, {
      cache: "no-store",
      signal
    });
    if (!res.ok) {
      throw new Error(`Kick API HTTP ${res.status}`);
    }
    const data = await res.json();
    if (mySession !== sessionId || signal.aborted) return;

    if (!data?.livestream) {
      teardownStream();
      setStatus(`${channel} is offline`);
      postToParent({ type: "PREVIEW_STATUS_READY" });
      return;
    }

    const playbackUrl = data.playback_url;
    if (!playbackUrl) {
      throw new Error("Missing Kick playback_url");
    }

    startHlsPlayback(playbackUrl, mySession, "kick", channel, null);
  }

  function startStream(opts) {
    sessionId++;
    const mySession = sessionId;
    fallbackTriggered = false;
    triedProfileKeys = new Set();
    currentProfileKey = "";

    currentPlatform = opts.platform === "kick" ? "kick" : "twitch";
    currentChannel = String(opts.channel || "").trim().toLowerCase();
    currentMuted = opts.muted !== false && opts.muted !== "false";
    const parsedVol = parseFloat(opts.volume);
    currentVolume = (!isNaN(parsedVol) && parsedVol >= 0 && parsedVol <= 1) ? parsedVol : 0.8;
    const rawMode = opts.qualityMode || "fast";
    qualityMode = (rawMode === "dynamic" || rawMode === "auto") ? rawMode : "fast";
    isPinned = opts.pinned === true || opts.pinned === "true";
    targetQuality = sanitizeQuality(opts.quality || (isPinned ? "chunked" : (qualityMode === "auto" ? "auto" : "480p")));

    teardownStream();
    playbackStartTime = performance.now();

    if (!currentChannel) return;

    video.muted = currentMuted;
    video.volume = currentVolume;

    postToParent({
      type: "PREVIEW_FRAME_READY",
      muted: currentMuted,
      volume: currentVolume
    });

    const controller = new AbortController();
    activeAbort = controller;

    if (currentPlatform === "twitch") {
      const profiles = getOrderedTwitchProfiles();
      loadTwitchWithProfile(currentChannel, profiles[0], mySession, controller.signal).catch((err) => {
        if (mySession !== sessionId || controller.signal.aborted) return;
        triggerEmbedFallback(err && err.message ? err.message : "twitch-init-failed");
      });
    } else {
      loadKickStream(currentChannel, mySession, controller.signal).catch((err) => {
        if (mySession !== sessionId || controller.signal.aborted) return;
        triggerEmbedFallback(err && err.message ? err.message : "kick-init-failed");
      });
    }
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;
    const data = event.data;
    if (!data || typeof data !== "object") return;

    if (data.type === "PREVIEW_LOAD_STREAM") {
      startStream(data);
    } else if (data.type === "PREVIEW_STOP") {
      sessionId++;
      currentChannel = "";
      teardownStream();
    } else if (data.type === "PREVIEW_AUDIO_TOGGLE") {
      currentMuted = !!data.muted;
      if (typeof data.volume === "number") {
        currentVolume = Math.max(0, Math.min(1, data.volume));
      }
      applyAudioState();
    } else if (data.type === "PREVIEW_SET_QUALITY") {
      if (data.qualityMode === "dynamic" || data.qualityMode === "auto" || data.qualityMode === "fast") {
        qualityMode = data.qualityMode;
      }
      if (data.quality) {
        const nextQ = sanitizeQuality(data.quality);
        if (nextQ === "chunked" || nextQ === "source") {
          isPinned = true;
          clearDynamicBump();
        } else if (nextQ === "auto") {
          clearDynamicBump();
        }
        applyQualityToHls(nextQ, false);
      }
    } else if (data.type === "PREVIEW_TRIGGER_PIP") {
      if (document.pictureInPictureElement) {
        document.exitPictureInPicture().catch(() => {});
      } else if (document.pictureInPictureEnabled && typeof video.requestPictureInPicture === "function") {
        video.requestPictureInPicture().catch(() => {});
      }
    }
  });

  window.addEventListener("pagehide", () => {
    sessionId++;
    teardownStream();
  });

  // Prime preferred winning profile from background.js before starting initial stream
  const urlParams = new URLSearchParams(window.location.search);
  const initOpts = {
    platform: urlParams.get("platform") || "twitch",
    channel: urlParams.get("channel") || "",
    muted: urlParams.get("muted") !== "false",
    volume: urlParams.get("volume") || "0.8",
    qualityMode: urlParams.get("qualityMode") || "fast",
    pinned: urlParams.get("pinned") === "true",
    quality: urlParams.get("quality") || ""
  };

  if (initOpts.platform === "twitch" && runtimeApi && typeof runtimeApi.sendMessage === "function") {
    try {
      Promise.resolve(runtimeApi.sendMessage({ type: "SP_ADBLOCK_GET_PROFILE" }))
        .then((res) => {
          if (res && res.ok && res.profile) {
            preferredProfileKey = res.profile;
          }
        })
        .catch(() => {})
        .finally(() => {
          if (initOpts.channel) {
            startStream(initOpts);
          }
        });
      return;
    } catch (_) {}
  }

  if (initOpts.channel) {
    startStream(initOpts);
  }
})();
