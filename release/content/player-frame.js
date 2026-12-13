(() => {
  // Only activate if running inside an iframe preview
  const isIframe = window.self !== window.top;
  if (!isIframe) return;

  const runtimeApi = (typeof browser !== "undefined" && browser.runtime)
    ? browser.runtime
    : (typeof chrome !== "undefined" && chrome.runtime ? chrome.runtime : null);

  const urlParams = new URLSearchParams(window.location.search);
  let currentMuted = urlParams.get("muted") !== "false";
  let currentVolume = parseFloat(urlParams.get("volume") || "0.8");
  if (isNaN(currentVolume) || currentVolume < 0 || currentVolume > 1) {
    currentVolume = 0.8;
  }

  // Quality settings from URL query params
  // qualityMode: "fast" (default: 480p hover, source on pin), "dynamic" (480p -> source after 3.5s), "auto" (platform default)
  const rawMode = urlParams.get("qualityMode") || "fast";
  let qualityMode = (rawMode === "dynamic" || rawMode === "auto") ? rawMode : "fast";
  let isPinned = urlParams.get("pinned") === "true";

  function sanitizeQuality(val) {
    if (!val || typeof val !== "string") return "480p";
    const cleaned = val.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (cleaned === "chunked" || cleaned === "source" || cleaned === "auto") return cleaned;
    const match = cleaned.match(/^(\d{3,4})p?$/);
    if (match) return `${match[1]}p`;
    return "480p";
  }

  let targetQuality = sanitizeQuality(urlParams.get("quality") || (isPinned ? "chunked" : "480p"));

  let videoElement = null;
  let gateDismissed = false;
  let dynamicBumpTimer = null;
  let controllerReady = false;
  let pendingControllerDispatch = null;
  let qualityReenforced = false;

  // Inject external page-world scripts (avoids inline CSP issues and Firefox Xray isolation)
  function injectPageScript(path, datasetAttrs) {
    if (!runtimeApi || typeof runtimeApi.getURL !== "function") return;
    try {
      const script = document.createElement("script");
      script.src = runtimeApi.getURL(path);
      if (datasetAttrs) {
        Object.keys(datasetAttrs).forEach((key) => {
          script.dataset[key] = datasetAttrs[key];
        });
      }
      script.onload = () => script.remove();
      script.onerror = () => script.remove();
      (document.head || document.documentElement).appendChild(script);
    } catch (_) {}
  }

  if (window.location.hostname === "player.twitch.tv") {
    injectPageScript("content/twitch-adblock.js");
  }
  injectPageScript("content/page-quality.js", { quality: targetQuality });

  function dispatchPageQuality(q, force = false) {
    const safeQ = sanitizeQuality(q);
    if (!safeQ) return;
    if (safeQ === "auto" && !force) return;
    if (!controllerReady) {
      pendingControllerDispatch = { targetQuality: safeQ, force: !!force };
      return;
    }
    try {
      window.postMessage({
        type: "SP_PAGE_SET_QUALITY",
        targetQuality: safeQ,
        force: !!force
      }, "*");
    } catch (_) {}
  }

  const playbackStartTime = performance.now();
  let firstFrameReported = false;
  let qualityConfigured = false;
  let lastReportedW = 0;
  let lastReportedH = 0;
  let lastReportedLabel = "";

  function formatResolutionLabel(h) {
    if (h >= 2160) return "2160p";
    if (h >= 1440) return "1440p";
    if (h >= 1080) return "1080p";
    if (h >= 720) return "720p";
    if (h >= 480) return "480p";
    if (h >= 360) return "360p";
    return `${h}p`;
  }

  function reportVideoResolution(video) {
    if (!video || !video.videoHeight) return;
    const h = video.videoHeight;
    const w = video.videoWidth;
    const label = formatResolutionLabel(h);

    if (w !== lastReportedW || h !== lastReportedH || label !== lastReportedLabel) {
      lastReportedW = w;
      lastReportedH = h;
      lastReportedLabel = label;
      try {
        window.parent.postMessage({
          type: "PREVIEW_RESOLUTION_UPDATE",
          videoWidth: w,
          videoHeight: h,
          label: label
        }, "*");
      } catch (_) {}

      // Re-enforce 480p once if Twitch's startup state overrode Lite quality with >=720p
      if (!qualityReenforced && !isPinned && qualityMode !== "auto" && targetQuality === "480p" && h >= 720) {
        qualityReenforced = true;
        dispatchPageQuality("480p", true);
      }
    }

    if (!firstFrameReported && video.currentTime > 0) {
      firstFrameReported = true;
      const loadTimeMs = Math.round(performance.now() - playbackStartTime);
      const loadTimeSec = (loadTimeMs / 1000).toFixed(2);
      try {
        window.parent.postMessage({
          type: "PREVIEW_FIRST_FRAME",
          loadTimeMs: loadTimeMs,
          loadTimeSec: loadTimeSec,
          label: label
        }, "*");
      } catch (_) {}
    }
  }

  function attemptQualityConfiguration() {
    if (qualityMode === "auto" || qualityConfigured) return;
    qualityConfigured = true;
    dispatchPageQuality(targetQuality);
  }

  function attachVideoListeners(video) {
    if (!video) return;

    const onTimeUpdate = () => {
      if (!firstFrameReported) {
        reportVideoResolution(video);
      }
      if (!qualityConfigured && video.currentTime > 0.05) {
        attemptQualityConfiguration();
      }
      if (firstFrameReported && (qualityConfigured || qualityMode === "auto")) {
        video.removeEventListener("timeupdate", onTimeUpdate);
      }
    };

    video.addEventListener("resize", () => reportVideoResolution(video));
    video.addEventListener("loadedmetadata", () => reportVideoResolution(video));
    video.addEventListener("timeupdate", onTimeUpdate);
    video.addEventListener("playing", () => {
      reportVideoResolution(video);
      if (!qualityConfigured) {
        attemptQualityConfiguration();
      }
      if (qualityMode === "dynamic" && !isPinned && !dynamicBumpTimer) {
        dynamicBumpTimer = setTimeout(() => {
          dynamicBumpTimer = null;
          if (!isPinned && qualityMode === "dynamic") {
            targetQuality = "chunked";
            dispatchPageQuality("chunked", true);
          }
        }, 3500);
      }
    });
  }

  function dismissContentGate() {
    if (gateDismissed) return;
    const gateButton = document.querySelector(
      ".content-overlay-gate__allow-pointers button, [data-a-target='player-overlay-mature-accept']"
    );
    if (gateButton) {
      gateDismissed = true;
      try { gateButton.click(); } catch (_) {}
    }
  }

  function applyAudioState(video) {
    if (!video) return;

    try {
      video.muted = currentMuted;
      video.volume = currentVolume;
      if (video.paused) {
        const playPromise = video.play();
        if (playPromise && typeof playPromise.catch === "function") {
          playPromise.catch(() => {
            video.muted = true;
            if (!currentMuted) {
              currentMuted = true;
              try {
                window.parent.postMessage({
                  type: "PREVIEW_AUDIO_STATE",
                  muted: true,
                  volume: currentVolume
                }, "*");
              } catch (_) {}
            }
            video.play().catch(() => {});
          });
        }
      }
    } catch (_) {}

    dismissContentGate();
  }

  function bindVideoElement(video) {
    if (!video || video === videoElement) return;
    videoElement = video;
    attachVideoListeners(video);
    applyAudioState(video);
    if (!video.paused && video.currentTime > 0.05) {
      attemptQualityConfiguration();
    }
    try {
      window.parent.postMessage({
        type: "PREVIEW_FRAME_READY",
        muted: currentMuted,
        volume: currentVolume
      }, "*");
    } catch (_) {}
  }

  // Observe DOM only until video is attached & playing (stays O(1) while videoElement is connected)
  const observer = new MutationObserver(() => {
    if (!videoElement || !videoElement.isConnected) {
      const video = document.querySelector("video");
      if (video) {
        bindVideoElement(video);
      }
    }
    if (!gateDismissed && !firstFrameReported) {
      dismissContentGate();
    }
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true
  });

  const existingVideo = document.querySelector("video");
  if (existingVideo) {
    bindVideoElement(existingVideo);
  }

  // Forward extension keyboard shortcuts when focus is inside the iframe
  const FORWARDED_KEYS = new Set(["Escape", "m", "M", "p", "P", "t", "T", "s", "S", "1", "2", "3", "4"]);
  window.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (!FORWARDED_KEYS.has(e.key)) return;
    const tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : "";
    if (tag === "input" || tag === "textarea" || tag === "select" || (e.target && e.target.isContentEditable)) return;

    e.preventDefault();
    e.stopPropagation();
    try {
      window.parent.postMessage({
        type: "PREVIEW_KEY_ACTION",
        key: e.key
      }, "*");
    } catch (_) {}
  }, { capture: true });

  // Listen for messages from preview-core parent window and injected page script
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (!data || typeof data !== "object") return;

    if (event.source === window) {
      if (data.type === "SP_PAGE_CONTROLLER_READY") {
        controllerReady = true;
        if (pendingControllerDispatch) {
          const pending = pendingControllerDispatch;
          pendingControllerDispatch = null;
          dispatchPageQuality(pending.targetQuality, pending.force);
        }
      } else if (data.type === "SP_PAGE_QUALITY_SET") {
        try {
          window.parent.postMessage({
            type: "PREVIEW_QUALITY_CONFIRMED",
            quality: data.quality
          }, "*");
        } catch (_) {}
      } else if (data.type === "SP_ADBLOCK_BG_REQ" && data.id && data.url) {
        if (runtimeApi && typeof runtimeApi.sendMessage === "function") {
          try {
            Promise.resolve(
              runtimeApi.sendMessage({
                type: "SP_ADBLOCK_FETCH",
                id: data.id,
                url: data.url,
                method: data.method || "GET",
                headers: data.headers || {},
                body: data.body || null,
                timeout: data.timeout || 3200
              })
            )
              .then((res) => {
                window.postMessage({
                  type: "SP_ADBLOCK_BG_RES",
                  id: data.id,
                  ok: Boolean(res && res.ok),
                  status: (res && res.status) || 0,
                  text: (res && res.text) || "",
                  error: res && res.error
                }, "*");
              })
              .catch((err) => {
                window.postMessage({
                  type: "SP_ADBLOCK_BG_RES",
                  id: data.id,
                  ok: false,
                  status: 0,
                  error: (err && err.message) || "Bridge error"
                }, "*");
              });
          } catch (_) {}
        }
      }
      return;
    }

    if (event.source !== window.parent) return;

    if (data.type === "PREVIEW_AUDIO_TOGGLE") {
      currentMuted = !!data.muted;
      if (typeof data.volume === "number") {
        currentVolume = Math.max(0, Math.min(1, data.volume));
      }

      const video = (videoElement && videoElement.isConnected) ? videoElement : document.querySelector("video");
      if (video) {
        applyAudioState(video);
      }
    } else if (data.type === "PREVIEW_SET_QUALITY") {
      if (data.qualityMode && (data.qualityMode === "dynamic" || data.qualityMode === "auto" || data.qualityMode === "fast")) {
        qualityMode = data.qualityMode;
      }
      if (data.quality) {
        const nextQuality = sanitizeQuality(data.quality);
        if (nextQuality === "chunked" || nextQuality === "source") {
          isPinned = true;
          if (dynamicBumpTimer) {
            clearTimeout(dynamicBumpTimer);
            dynamicBumpTimer = null;
          }
        } else if (nextQuality === "auto") {
          if (dynamicBumpTimer) {
            clearTimeout(dynamicBumpTimer);
            dynamicBumpTimer = null;
          }
        }
        targetQuality = nextQuality;
        qualityConfigured = true;
        dispatchPageQuality(targetQuality, true);
      }
    } else if (data.type === "PREVIEW_TRIGGER_PIP") {
      const video = (videoElement && videoElement.isConnected) ? videoElement : document.querySelector("video");
      if (video) {
        if (document.pictureInPictureElement) {
          document.exitPictureInPicture().catch(() => {});
        } else if (document.pictureInPictureEnabled && typeof video.requestPictureInPicture === "function") {
          video.requestPictureInPicture().catch(() => {});
        }
      }
    }
  });
})();
