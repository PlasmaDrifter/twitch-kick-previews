(() => {
  "use strict";

  const runtimeApi = (typeof browser !== "undefined" && browser.runtime)
    ? browser.runtime
    : (typeof chrome !== "undefined" && chrome.runtime ? chrome.runtime : null);

  const video = document.getElementById("video");
  const statusEl = document.getElementById("status");

  const adblockLib = window.StreamPreviewAdblock;
  const FORWARDED_KEYS = new Set(["Escape", "m", "M", "p", "P", "t", "T", "s", "S", "1", "2", "3", "4"]);
  const SAFE_BUFFER_MARGIN_S = 0.25;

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
  let currentProfileKey = "";
  let primaryCleanReported = false;
  let fallbackTriggered = false;
  let wasMutedBeforeZeroLive = null;
  let stallTimer = null;
  let stalledSince = 0;
  let lastStallVideoTime = null;
  let lastNudgeAt = 0;
  let entryRecoveryTimer = null;
  let emptyLevelRetries = 0;

  function persistWinningProfile(profileKey) {
    if (!profileKey) return;
    preferredProfileKey = profileKey;
    if (runtimeApi && typeof runtimeApi.sendMessage === "function") {
      try {
        Promise.resolve(runtimeApi.sendMessage({
          type: "SP_ADBLOCK_SET_PROFILE",
          profile: profileKey
        })).catch(() => {});
      } catch (_) {}
    }
  }

  function getDecodedFrameCount(videoEl) {
    if (!videoEl) return null;
    try {
      if (typeof videoEl.getVideoPlaybackQuality === "function") {
        const quality = videoEl.getVideoPlaybackQuality();
        if (quality && Number.isFinite(quality.totalVideoFrames)) {
          return quality.totalVideoFrames;
        }
      }
      if (Number.isFinite(videoEl.webkitDecodedFrameCount)) {
        return videoEl.webkitDecodedFrameCount;
      }
    } catch (_) {}
    return null;
  }

  function nudgeVideoToLiveBuffer() {
    if (!video || video.buffered.length === 0) return false;
    const currentTime = video.currentTime;
    const bufferEnd = video.buffered.end(video.buffered.length - 1);
    const bufferAhead = Math.max(0, bufferEnd - currentTime);
    for (let i = 0; i < video.buffered.length; i += 1) {
      const start = video.buffered.start(i);
      const end = video.buffered.end(i);
      if (start > currentTime + 0.1 && end - start >= 0.25) {
        video.currentTime = Math.min(start + 0.02, end);
        if (adblockEngine && typeof adblockEngine.recordDisjointGap === "function") {
          adblockEngine.recordDisjointGap();
        }
        return true;
      }
    }
    if (adblockEngine && adblockEngine.activeStage === "stage-3-strict" && bufferAhead >= 0.45) {
      video.currentTime = Math.max(currentTime, bufferEnd - SAFE_BUFFER_MARGIN_S);
      return true;
    }
    if (bufferAhead >= 0.5) {
      video.currentTime = Math.min(currentTime + SAFE_BUFFER_MARGIN_S, bufferEnd);
      return true;
    }
    return false;
  }

  function syncStallGuard(isAdActive) {
    if (!isAdActive) {
      if (stallTimer !== null) {
        clearInterval(stallTimer);
        stallTimer = null;
      }
      stalledSince = 0;
      lastStallVideoTime = null;
      return;
    }
    if (stallTimer !== null) return;
    stallTimer = setInterval(() => {
      if (!adblockEngine.isAdActive || video.paused || video.error) {
        stalledSince = 0;
        lastStallVideoTime = null;
        return;
      }
      const now = Date.now();
      const isStrict = adblockEngine.activeStage === "stage-3-strict";
      const timeFrozen = isStrict && lastStallVideoTime !== null && Math.abs(video.currentTime - lastStallVideoTime) < 0.01;
      lastStallVideoTime = video.currentTime;
      if (video.readyState > 2 && !timeFrozen) {
        stalledSince = 0;
        return;
      }
      if (stalledSince === 0) {
        stalledSince = now;
        return;
      }
      const thresholdMs = isStrict ? 1000 : 1500;
      const cooldownMs = isStrict ? 2200 : 3500;
      if (now - stalledSince <= thresholdMs || now - lastNudgeAt < cooldownMs) return;
      lastNudgeAt = now;
      stalledSince = 0;
      nudgeVideoToLiveBuffer();
      video.play().catch(() => {});
    }, 1000);
  }

  const adblockEngine = adblockLib ? new adblockLib.TwitchAdblockEngine({
    onWinningProfile: (profileKey) => persistWinningProfile(profileKey),
    onAdStateChange: ({ isAdActive }) => {
      syncStallGuard(isAdActive);
      if (!isAdActive) {
        emptyLevelRetries = 0;
      }
    },
    onZeroLiveFallbackChange: (active) => {
      if (active) {
        if (wasMutedBeforeZeroLive === null) {
          wasMutedBeforeZeroLive = video.muted;
        }
        video.muted = true;
      } else if (wasMutedBeforeZeroLive !== null) {
        video.muted = currentMuted ? true : wasMutedBeforeZeroLive;
        wasMutedBeforeZeroLive = null;
      }
    },
    onStrictRecoveryNeeded: (delayMs) => {
      const run = () => {
        if (Date.now() - lastNudgeAt < 2200 || video.paused || video.error) return;
        if (nudgeVideoToLiveBuffer()) {
          lastNudgeAt = Date.now();
          video.play().catch(() => {});
        }
      };
      if (entryRecoveryTimer !== null) {
        clearTimeout(entryRecoveryTimer);
        entryRecoveryTimer = null;
      }
      if (delayMs > 0) {
        const scheduledSession = sessionId;
        entryRecoveryTimer = setTimeout(() => {
          entryRecoveryTimer = null;
          if (scheduledSession === sessionId) run();
        }, delayMs);
      } else {
        run();
      }
    }
  }) : null;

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

  function teardownStream() {
    clearDynamicBump();
    if (entryRecoveryTimer !== null) {
      clearTimeout(entryRecoveryTimer);
      entryRecoveryTimer = null;
    }
    syncStallGuard(false);
    wasMutedBeforeZeroLive = null;
    emptyLevelRetries = 0;
    if (adblockEngine) {
      adblockEngine.destroy();
    }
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
    primaryCleanReported = false;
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
      video.muted = (wasMutedBeforeZeroLive !== null) ? true : currentMuted;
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

  function createAdblockPlaylistLoader(mySession, channel, signal) {
    const BaseLoader = Hls.DefaultConfig.loader;
    return class AdblockPlaylistLoader {
      constructor(config) {
        this.inner = new BaseLoader(config);
        this.aborted = false;
      }

      get context() {
        return this.inner.context;
      }

      set context(val) {
        this.inner.context = val;
      }

      get stats() {
        return this.inner.stats;
      }

      getCacheAge() {
        return typeof this.inner.getCacheAge === "function" ? this.inner.getCacheAge() : null;
      }

      getResponseHeader(name) {
        return typeof this.inner.getResponseHeader === "function" ? this.inner.getResponseHeader(name) : null;
      }

      abort() {
        this.aborted = true;
        if (typeof this.inner.abort === "function") {
          this.inner.abort();
        }
      }

      destroy() {
        this.aborted = true;
        if (typeof this.inner.destroy === "function") {
          this.inner.destroy();
        }
      }

      load(context, config, callbacks) {
        this.aborted = false;
        const origOnSuccess = callbacks.onSuccess;
        this.inner.load(context, config, {
          ...callbacks,
          onSuccess: (response, stats, ctx, networkDetails) => {
            if (this.aborted || mySession !== sessionId) return;
            const rawText = response && response.data;
            if (
              !adblockEngine ||
              !adblockLib ||
              typeof rawText !== "string" ||
              !adblockLib.isMediaPlaylist(rawText)
            ) {
              origOnSuccess(response, stats, ctx, networkDetails);
              return;
            }

            const primaryUrl = (ctx && ctx.url) || context.url || "";

            // Fast synchronous path when playlist has zero ad markers
            if (!adblockLib.hasAdMarkers(rawText)) {
              adblockEngine.onCleanMediaPlaylist(channel, rawText, primaryUrl);
              if (!primaryCleanReported && currentProfileKey) {
                primaryCleanReported = true;
                persistWinningProfile(currentProfileKey);
              }
              origOnSuccess(response, stats, ctx, networkDetails);
              return;
            }

            adblockEngine
              .processMediaPlaylist(channel, rawText, targetQuality, currentProfileKey, signal, {
                primaryUrl,
                video,
                getDecodedFrameCount
              })
              .then((result) => {
                if (this.aborted || mySession !== sessionId) return;
                origOnSuccess({ ...response, data: result.manifest }, stats, ctx, networkDetails);
              })
              .catch(() => {
                if (this.aborted || mySession !== sessionId) return;
                const gapFallback = typeof adblockLib.markAdSegmentsAsGaps === "function"
                  ? adblockLib.markAdSegmentsAsGaps(rawText, { primaryBaseUrl: primaryUrl || null })
                  : { ok: false };
                if (gapFallback.ok) {
                  origOnSuccess({ ...response, data: gapFallback.manifest }, stats, ctx, networkDetails);
                  return;
                }
                const fallback = adblockLib.rewriteMediaPlaylist(rawText, {
                  strictMode: true,
                  primaryBaseUrl: primaryUrl || null
                });
                origOnSuccess({ ...response, data: fallback.manifest }, stats, ctx, networkDetails);
              });
          }
        });
      }
    };
  }

  function startHlsPlayback(masterUrl, mySession, platform, channel, signal) {
    if (typeof Hls === "undefined" || !Hls.isSupported()) {
      triggerEmbedFallback("hls-unsupported");
      return;
    }

    if (activeHls) {
      try { activeHls.destroy(); } catch (_) {}
      activeHls = null;
    }

    const hlsConfig = {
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
    };
    if (platform === "twitch" && adblockEngine) {
      hlsConfig.pLoader = createAdblockPlaylistLoader(mySession, channel, signal);
    }

    const hls = new Hls(hlsConfig);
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

    hls.on(Hls.Events.ERROR, (_ev, data) => {
      if (mySession !== sessionId || !data) return;
      if (
        platform === "twitch" &&
        adblockEngine &&
        adblockEngine.isAdActive &&
        (data.details === Hls.ErrorDetails.FRAG_GAP ||
          data.details === Hls.ErrorDetails.LEVEL_EMPTY_ERROR ||
          data.details === Hls.ErrorDetails.LEVEL_LOAD_ERROR ||
          data.details === Hls.ErrorDetails.LEVEL_PARSING_ERROR)
      ) {
        if (data.fatal && emptyLevelRetries < 6) {
          emptyLevelRetries += 1;
          setTimeout(() => {
            if (mySession === sessionId && activeHls === hls) {
              hls.startLoad(-1);
            }
          }, 1200);
        }
        return;
      }
      if (!data.fatal) return;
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
    const token = await adblockEngine.fetchGqlToken(channel, profile, 3500, signal);
    if (mySession !== sessionId || signal.aborted) return;
    const masterUrl = adblockEngine.buildUsherMasterUrl(channel, profile, token);
    startHlsPlayback(masterUrl, mySession, "twitch", channel, signal);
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

    startHlsPlayback(playbackUrl, mySession, "kick", channel, signal);
  }

  function startStream(opts) {
    sessionId++;
    const mySession = sessionId;
    fallbackTriggered = false;
    currentProfileKey = "";
    primaryCleanReported = false;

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

    if (currentPlatform === "twitch" && adblockEngine) {
      adblockEngine.resetForChannel(currentChannel);
    }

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
      if (!adblockEngine) {
        triggerEmbedFallback("adblock-engine-missing");
        return;
      }
      const profiles = adblockEngine.getOrderedProfiles(preferredProfileKey);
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
      if (wasMutedBeforeZeroLive !== null) {
        wasMutedBeforeZeroLive = currentMuted;
      }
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
