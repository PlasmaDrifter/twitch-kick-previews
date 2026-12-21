(() => {
  // Only activate if running inside an iframe preview
  const isIframe = window.self !== window.top;
  if (!isIframe) return;

  const runtimeApi = (typeof browser !== "undefined" && browser.runtime)
    ? browser.runtime
    : (typeof chrome !== "undefined" && chrome.runtime ? chrome.runtime : null);

  const urlParams = new URLSearchParams(window.location.search);
  const currentHost = window.location.hostname.toLowerCase();
  const currentPlatform = (currentHost === "kick.com" || currentHost.endsWith(".kick.com")) ? "kick" : "twitch";
  const currentChannel = (() => {
    const qChannel = (urlParams.get("channel") || "").trim().toLowerCase();
    if (qChannel) return qChannel;
    const parts = String(window.location.pathname || "").split("/").filter(Boolean);
    return parts.length > 0 ? parts[0].toLowerCase() : "";
  })();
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
  let adblockScope = "";
  let cachedPreferredProfile = "";

  function postToParent(payload) {
    try {
      window.parent.postMessage({
        ...payload,
        platform: currentPlatform,
        channel: currentChannel
      }, "*");
    } catch (_) {}
  }

  // Inject external page-world scripts (avoids inline CSP issues and Firefox Xray isolation)
  function injectPageScript(path, datasetAttrs) {
    if (!runtimeApi || typeof runtimeApi.getURL !== "function") return;
    const appendScript = () => {
      try {
        const host = document.head || document.documentElement;
        if (!host) return false;
        const script = document.createElement("script");
        script.src = runtimeApi.getURL(path);
        script.async = false;
        if (datasetAttrs) {
          Object.keys(datasetAttrs).forEach((key) => {
            script.dataset[key] = datasetAttrs[key];
          });
        }
        script.onload = () => script.remove();
        script.onerror = () => script.remove();
        host.appendChild(script);
        return true;
      } catch (_) {
        return false;
      }
    };
    if (!appendScript()) {
      document.addEventListener("DOMContentLoaded", appendScript, { once: true });
    }
  }

  function isLowResPreferred() {
    return !isPinned && qualityMode !== "auto" && targetQuality === "480p";
  }

  if (currentPlatform === "twitch") {
    injectPageScript("content/twitch-adblock.js", {
      preferLowRes: isLowResPreferred() ? "true" : "false"
    });
    injectPageScript("content/page-quality.js", { quality: targetQuality });
    if (runtimeApi && typeof runtimeApi.sendMessage === "function") {
      try {
        Promise.resolve(runtimeApi.sendMessage({ type: "SP_ADBLOCK_GET_PROFILE" }))
          .then((res) => {
            if (res && res.ok && res.profile) {
              cachedPreferredProfile = res.profile;
              window.postMessage({
                type: "SP_ADBLOCK_PREFERRED_PROFILE",
                profile: res.profile
              }, "*");
            }
          })
          .catch(() => {});
      } catch (_) {}
    }
  }

  window.addEventListener("pagehide", () => {
    if (adblockScope && runtimeApi && typeof runtimeApi.sendMessage === "function") {
      try {
        Promise.resolve(runtimeApi.sendMessage({
          type: "SP_ADBLOCK_ABORT_SCOPE",
          scope: adblockScope
        })).catch(() => {});
      } catch (_) {}
    }
  });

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
      postToParent({
        type: "PREVIEW_RESOLUTION_UPDATE",
        videoWidth: w,
        videoHeight: h,
        label: label
      });

      // Re-enforce 480p once if Twitch's startup state overrode Lite quality with >=720p
      if (currentPlatform === "twitch" && !qualityReenforced && !isPinned && qualityMode !== "auto" && targetQuality === "480p" && h >= 720) {
        qualityReenforced = true;
        dispatchPageQuality("480p", true);
      }
    }

    if (!firstFrameReported && video.currentTime > 0) {
      firstFrameReported = true;
      const loadTimeMs = Math.round(performance.now() - playbackStartTime);
      const loadTimeSec = (loadTimeMs / 1000).toFixed(2);
      postToParent({
        type: "PREVIEW_FIRST_FRAME",
        loadTimeMs: loadTimeMs,
        loadTimeSec: loadTimeSec,
        label: label
      });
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
    postToParent({
      type: "PREVIEW_FRAME_READY",
      muted: currentMuted,
      volume: currentVolume
    });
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

  const startObserver = () => {
    if (!document.documentElement) return false;
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true
    });
    const existingVideo = document.querySelector("video");
    if (existingVideo) {
      bindVideoElement(existingVideo);
    }
    return true;
  };
  if (!startObserver()) {
    document.addEventListener("DOMContentLoaded", startObserver, { once: true });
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
        postToParent({
          type: "PREVIEW_QUALITY_CONFIRMED",
          quality: data.quality
        });
      } else if (data.type === "SP_ADBLOCK_WINNING_PROFILE" && data.profile) {
        cachedPreferredProfile = data.profile;
        if (runtimeApi && typeof runtimeApi.sendMessage === "function") {
          try {
            Promise.resolve(runtimeApi.sendMessage({
              type: "SP_ADBLOCK_SET_PROFILE",
              profile: data.profile
            })).catch(() => {});
          } catch (_) {}
        }
      } else if (data.type === "SP_ADBLOCK_BG_ABORT" && data.id) {
        if (runtimeApi && typeof runtimeApi.sendMessage === "function") {
          try {
            Promise.resolve(runtimeApi.sendMessage({
              type: "SP_ADBLOCK_ABORT",
              id: data.id
            })).catch(() => {});
          } catch (_) {}
        }
      } else if (data.type === "SP_ADBLOCK_READY") {
        if (data.scope) {
          adblockScope = String(data.scope);
        }
        if (cachedPreferredProfile) {
          window.postMessage({
            type: "SP_ADBLOCK_PREFERRED_PROFILE",
            profile: cachedPreferredProfile
          }, "*");
        }
        window.postMessage({
          type: "SP_ADBLOCK_CONFIG",
          preferLowRes: isLowResPreferred()
        }, "*");
      } else if (data.type === "SP_ADBLOCK_BG_REQ" && data.id && data.url) {
        if (data.scope) {
          adblockScope = String(data.scope);
        }
        if (runtimeApi && typeof runtimeApi.sendMessage === "function") {
          try {
            Promise.resolve(
              runtimeApi.sendMessage({
                type: "SP_ADBLOCK_FETCH",
                id: data.id,
                scope: data.scope || adblockScope,
                url: data.url,
                method: data.method || "GET",
                headers: data.headers || {},
                body: data.body || null,
                timeout: data.timeout || 2600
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
          } catch (err) {
            window.postMessage({
              type: "SP_ADBLOCK_BG_RES",
              id: data.id,
              ok: false,
              status: 0,
              error: (err && err.message) || "Bridge error"
            }, "*");
          }
        } else {
          window.postMessage({
            type: "SP_ADBLOCK_BG_RES",
            id: data.id,
            ok: false,
            status: 0,
            error: "Runtime unavailable"
          }, "*");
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
        if (currentPlatform === "twitch") {
          window.postMessage({
            type: "SP_ADBLOCK_CONFIG",
            preferLowRes: isLowResPreferred()
          }, "*");
          dispatchPageQuality(targetQuality, true);
        }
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
