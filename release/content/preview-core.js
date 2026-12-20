(() => {
  if (window.StreamPreviewCore) return;

  const storageApi = typeof browser !== "undefined" ? browser.storage : chrome.storage;
  const runtimeApi = (typeof browser !== "undefined" && browser.runtime)
    ? browser.runtime
    : (typeof chrome !== "undefined" && chrome.runtime ? chrome.runtime : null);
  const SVG_NS = "http://www.w3.org/2000/svg";

  const EXTENSION_PLAYER_URL = (runtimeApi && typeof runtimeApi.getURL === "function")
    ? runtimeApi.getURL("player/preview.html")
    : "";
  const EXTENSION_ORIGIN = (() => {
    try {
      return EXTENSION_PLAYER_URL ? new URL(EXTENSION_PLAYER_URL).origin : "";
    } catch (_) {
      return "";
    }
  })();

  const SIZE_PRESETS = [
    { label: "S", width: 360 },
    { label: "M", width: 480 },
    { label: "L", width: 640 },
    { label: "XL", width: 800 }
  ];

  const NON_CHANNEL_PATHS = new Set([
    "directory", "videos", "p", "downloads", "search", "settings",
    "subscriptions", "inventory", "drops", "messages", "friends",
    "turbo", "prime", "wallet", "login", "signup", "team", "popout",
    "jobs", "legal", "categories", "following", "browse", "video",
    "terms-of-service", "privacy-policy", "community-guidelines",
    "dmca", "support", "about", "press", "careers", "help", "dashboard",
    "home", "moderator", "store", "bits", "gifts", "security", "user",
    "u", "clip", "clips", "schedule", "broadcast", "extensions",
    "creatorcamp", "embed"
  ]);

  const ALLOWED_PLAYER_ORIGINS = new Set([
    "https://player.twitch.tv",
    "https://player.kick.com"
  ]);
  if (EXTENSION_ORIGIN) {
    ALLOWED_PLAYER_ORIGINS.add(EXTENSION_ORIGIN);
  }

  function createEl(tag, className = "", attrs = null, text = "") {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        node.setAttribute(k, v);
      }
    }
    if (text) node.textContent = text;
    return node;
  }

  function createSvg(className, viewBox, shapes, strokeMode = false) {
    const svg = document.createElementNS(SVG_NS, "svg");
    if (className) svg.setAttribute("class", className);
    svg.setAttribute("viewBox", viewBox);
    if (strokeMode) {
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-linecap", "round");
      svg.setAttribute("stroke-linejoin", "round");
    }
    for (const shape of shapes) {
      const child = document.createElementNS(SVG_NS, shape.tag);
      for (const [k, v] of Object.entries(shape.attrs)) {
        child.setAttribute(k, v);
      }
      svg.appendChild(child);
    }
    return svg;
  }

  function buildWindowTemplate() {
    const container = createEl("div", "sp-window");

    // Header
    const header = createEl("div", "sp-header");
    const headerLeft = createEl("div", "sp-header-left");
    headerLeft.appendChild(createEl("span", "sp-dot"));
    headerLeft.appendChild(createEl("span", "sp-channel-name"));
    headerLeft.appendChild(createEl("span", "sp-quality-badge", { title: "Stream Quality" }, "Auto"));
    headerLeft.appendChild(createEl("span", "sp-stream-title"));

    const headerRight = createEl("div", "sp-header-right");

    const togetherBtn = createEl("button", "sp-btn sp-btn-together", {
      type: "button",
      title: "Play Together (Fill Screen)"
    });
    togetherBtn.appendChild(createSvg("", "0 0 24 24", [
      { tag: "path", attrs: { d: "M3 3h8v8H3V3zm10 0h8v8h-8V3zM3 13h8v8H3v-8zm10 0h8v8h-8v-8z" } }
    ]));

    const pinBtn = createEl("button", "sp-btn sp-btn-pin", {
      type: "button",
      title: "Pin / Detach (P)"
    });
    pinBtn.appendChild(createSvg("", "0 0 24 24", [
      { tag: "path", attrs: { d: "M16 12V4h1V2H7v2h1v8l-2 2v2h5.2v6h1.6v-6H18v-2l-2-2z" } }
    ]));

    const sizeBtn = createEl("button", "sp-btn sp-btn-size", {
      type: "button",
      title: "Cycle Size"
    });

    const swapBtn = createEl("button", "sp-btn sp-btn-swap", {
      type: "button",
      title: "Swap Position (S)"
    });
    swapBtn.appendChild(createSvg("sp-icon-swap-h", "0 0 24 24", [
      { tag: "path", attrs: { d: "M4 8h16M15 4l5 4-5 4M20 16H4M9 12l-5 4 5 4", "stroke-width": "2.5" } }
    ], true));
    swapBtn.appendChild(createSvg("sp-icon-swap-v", "0 0 24 24", [
      { tag: "path", attrs: { d: "M8 20V4M4 9l4-5 4 5M16 4v16M12 15l4 5 4-5", "stroke-width": "2.5" } }
    ], true));
    swapBtn.appendChild(createSvg("sp-icon-promote", "0 0 24 24", [
      { tag: "path", attrs: { d: "M20 12H4M11 19l-7-7 7-7", "stroke-width": "2.8" } }
    ], true));
    swapBtn.appendChild(createSvg("sp-icon-cycle", "0 0 24 24", [
      { tag: "path", attrs: { d: "M21 12a9 9 0 1 1-2.64-6.36L21 8M21 3v5h-5", "stroke-width": "2.5" } }
    ], true));
    swapBtn.appendChild(createSvg("sp-icon-grid", "0 0 24 24", [
      { tag: "polyline", attrs: { points: "5 9 2 12 5 15", "stroke-width": "2.2" } },
      { tag: "polyline", attrs: { points: "9 5 12 2 15 5", "stroke-width": "2.2" } },
      { tag: "polyline", attrs: { points: "15 19 12 22 9 19", "stroke-width": "2.2" } },
      { tag: "polyline", attrs: { points: "19 9 22 12 19 15", "stroke-width": "2.2" } },
      { tag: "line", attrs: { x1: "2", y1: "12", x2: "22", y2: "12", "stroke-width": "2.2" } },
      { tag: "line", attrs: { x1: "12", y1: "2", x2: "12", y2: "22", "stroke-width": "2.2" } }
    ], true));

    const volumeGroup = createEl("div", "sp-volume-group");
    const audioBtn = createEl("button", "sp-btn sp-btn-audio", {
      type: "button",
      title: "Unmute (M)"
    });
    audioBtn.appendChild(createSvg("sp-icon-muted", "0 0 24 24", [
      {
        tag: "path",
        attrs: {
          d: "M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06c1.38-.31 2.63-.95 3.69-1.81L19.73 21 21 19.73 4.27 3zM12 4L9.91 6.09 12 8.18V4z"
        }
      }
    ]));
    audioBtn.appendChild(createSvg("sp-icon-unmuted", "0 0 24 24", [
      {
        tag: "path",
        attrs: {
          d: "M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"
        }
      }
    ]));

    const volumeSlider = createEl("input", "sp-volume-slider", {
      type: "range",
      min: "0",
      max: "100",
      step: "2",
      value: "80",
      title: "Volume"
    });
    volumeGroup.appendChild(audioBtn);
    volumeGroup.appendChild(volumeSlider);

    const closeBtn = createEl("button", "sp-btn sp-btn-close", {
      type: "button",
      title: "Close (Esc)"
    });
    closeBtn.appendChild(createSvg("", "0 0 24 24", [
      { tag: "path", attrs: { d: "M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" } }
    ]));

    headerRight.appendChild(togetherBtn);
    headerRight.appendChild(pinBtn);
    headerRight.appendChild(sizeBtn);
    headerRight.appendChild(swapBtn);
    headerRight.appendChild(volumeGroup);
    headerRight.appendChild(closeBtn);

    header.appendChild(headerLeft);
    header.appendChild(headerRight);

    // Slot picker
    const slotPicker = createEl("div", "sp-slot-picker");
    slotPicker.appendChild(createEl("div", "sp-slot-title", null, "Move to Slot"));
    const slotGrid = createEl("div", "sp-slot-grid");
    const slots = [
      { slot: "0", title: "Top-Left (1)", name: "TL", num: "1" },
      { slot: "1", title: "Top-Right (2)", name: "TR", num: "2" },
      { slot: "2", title: "Bottom-Left (3)", name: "BL", num: "3" },
      { slot: "3", title: "Bottom-Right (4)", name: "BR", num: "4" }
    ];
    for (const s of slots) {
      const btn = createEl("button", "sp-slot-btn", {
        type: "button",
        "data-slot": s.slot,
        title: s.title
      });
      btn.appendChild(createEl("span", "sp-slot-name", null, s.name));
      btn.appendChild(createEl("span", "sp-slot-num", null, s.num));
      slotGrid.appendChild(btn);
    }
    slotPicker.appendChild(slotGrid);

    // Body
    const body = createEl("div", "sp-body");
    const loader = createEl("div", "sp-loader");
    loader.appendChild(createEl("div", "sp-spinner"));
    const iframe = createEl("iframe", "sp-iframe", {
      allowfullscreen: "",
      allow: "autoplay *; fullscreen *; encrypted-media *; picture-in-picture *"
    });
    body.appendChild(loader);
    body.appendChild(iframe);

    container.appendChild(header);
    container.appendChild(slotPicker);
    container.appendChild(body);
    return container;
  }

  class PreviewWindow {
    constructor(core, isPinnedMode = false) {
      this.core = core;
      this.isPinned = isPinnedMode;
      this.isAutoMainStream = false;
      this.hasUserAdjustedAudio = false;
      this.channel = null;
      this.platform = null;
      this.streamTitle = "";
      this.isMuted = true;
      this.currentVolume = 0.8;
      this.width = core.config.previewWidth;
      this.savedFloatingRect = null;
      this.showStartTime = 0;
      this.lastReportedLoadTime = null;
      this.currentQualityLabel = "Auto";
      this.awaitingNewFrame = false;
      this.audioSyncTimers = [];
      this.loaderFallbackTimer = null;
      this.usingFallbackEmbed = false;
      this.fastPlayerReady = false;

      this.container = null;
      this.header = null;
      this.iframe = null;
      this.loader = null;
      this.dot = null;
      this.channelNameEl = null;
      this.qualityBadgeEl = null;
      this.streamTitleEl = null;
      this.volumeGroup = null;
      this.audioBtn = null;
      this.volumeSlider = null;
      this.pinBtn = null;
      this.togetherBtn = null;
      this.swapBtn = null;
      this.sizeBtn = null;
      this.closeBtn = null;
      this.slotPicker = null;
      this.slotBtns = null;

      this.createDOM();
    }

    createDOM() {
      const container = this.core.getWindowTemplate().cloneNode(true);
      if (this.isPinned) {
        container.classList.add("sp-pinned-window");
      }

      container.style.left = "-9999px";
      container.style.top = "-9999px";
      document.body.appendChild(container);

      this.container = container;
      this.header = container.querySelector(".sp-header");
      this.iframe = container.querySelector(".sp-iframe");
      this.loader = container.querySelector(".sp-loader");
      this.dot = container.querySelector(".sp-dot");
      this.channelNameEl = container.querySelector(".sp-channel-name");
      this.qualityBadgeEl = container.querySelector(".sp-quality-badge");
      if (this.qualityBadgeEl) {
        this.qualityBadgeEl.style.display = this.core.config.showStatsBadge !== false ? "" : "none";
      }
      this.streamTitleEl = container.querySelector(".sp-stream-title");
      this.volumeGroup = container.querySelector(".sp-volume-group");
      this.audioBtn = container.querySelector(".sp-btn-audio");
      this.volumeSlider = container.querySelector(".sp-volume-slider");
      this.pinBtn = container.querySelector(".sp-btn-pin");
      this.togetherBtn = container.querySelector(".sp-btn-together");
      this.swapBtn = container.querySelector(".sp-btn-swap");
      this.sizeBtn = container.querySelector(".sp-btn-size");
      this.closeBtn = container.querySelector(".sp-btn-close");
      this.slotPicker = container.querySelector(".sp-slot-picker");
      this.slotBtns = this.slotPicker.querySelectorAll(".sp-slot-btn");

      const stopEventPropagation = (e) => e.stopPropagation();

      this.slotBtns.forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const slotIdx = parseInt(btn.dataset.slot, 10);
          this.core.moveStreamToSlot(this, slotIdx);
          this.closeSlotPicker();
        });
        btn.addEventListener("pointerdown", stopEventPropagation);
        btn.addEventListener("mousedown", stopEventPropagation);
      });

      this.slotPicker.addEventListener("pointerdown", stopEventPropagation);
      this.slotPicker.addEventListener("mousedown", stopEventPropagation);

      this.applySize(this.width);
      this.updateAudioButtonUI();
      this.updatePinButtonUI();

      this.audioBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.toggleAudio();
      });

      this.volumeSlider.addEventListener("input", (e) => {
        e.stopPropagation();
        this.hasUserAdjustedAudio = true;
        const val = parseInt(e.target.value, 10);
        if (val === 0) {
          this.isMuted = true;
        } else {
          this.isMuted = false;
          this.currentVolume = val / 100;
        }
        this.updateAudioButtonUI();
        this.sendAudioMessage();
      });

      this.volumeGroup.addEventListener("pointerdown", stopEventPropagation);
      this.volumeGroup.addEventListener("mousedown", stopEventPropagation);
      this.volumeSlider.addEventListener("pointerdown", stopEventPropagation);
      this.volumeSlider.addEventListener("mousedown", stopEventPropagation);

      this.pinBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.handlePinClick();
      });

      this.togetherBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.core.togglePlayTogether();
      });

      this.swapBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (this.core.isTiled && this.core.pinnedWindows.size >= 4) {
          this.toggleSlotPicker();
          return;
        }
        this.core.handleSwapWindow(this);
      });

      this.sizeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.cycleSize();
      });

      this.closeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.handleClose();
      });

      this.setupHeaderDrag();

      container.addEventListener("mousedown", () => {
        this.core.bringToFront(this);
      });

      container.addEventListener("mouseenter", () => {
        this.core.activeWindow = this;
        if (!this.isPinned) {
          this.core.clearLeaveTimer();
        }
      });

      container.addEventListener("mouseleave", () => {
        if (!this.isPinned) {
          this.core.scheduleHide();
        }
      });

      this.iframe.addEventListener("load", () => {
        if (!this.iframe) return;
        const src = this.iframe.getAttribute("src") || "";
        if (!src || src === "about:blank") return;
        if (!this.usingFallbackEmbed && EXTENSION_PLAYER_URL && src.startsWith(EXTENSION_PLAYER_URL)) {
          this.fastPlayerReady = true;
        }
        if (!this.channel) return;
        this.sendAudioMessage();
        if (this.usingFallbackEmbed) {
          this.clearAudioSyncTimers();
          this.audioSyncTimers.push(
            setTimeout(() => this.sendAudioMessage(), 400),
            setTimeout(() => this.sendAudioMessage(), 1200)
          );
        }
        // Keep spinner visible until video frame or offline status arrives, with fallback so error UI stays readable
        this.clearLoaderFallbackTimer();
        this.loaderFallbackTimer = setTimeout(() => {
          this.loaderFallbackTimer = null;
          if (this.loader) {
            this.loader.classList.add("sp-loaded");
          }
        }, 4000);
      });
    }

    clearLoaderFallbackTimer() {
      if (this.loaderFallbackTimer) {
        clearTimeout(this.loaderFallbackTimer);
        this.loaderFallbackTimer = null;
      }
    }

    markFrameLoaded() {
      this.clearLoaderFallbackTimer();
      if (this.loader) {
        this.loader.classList.add("sp-loaded");
      }
    }

    clearAudioSyncTimers() {
      for (let i = 0; i < this.audioSyncTimers.length; i++) {
        clearTimeout(this.audioSyncTimers[i]);
      }
      this.audioSyncTimers.length = 0;
    }

    getPlayerTargetOrigin() {
      if (!this.usingFallbackEmbed && EXTENSION_ORIGIN) return EXTENSION_ORIGIN;
      if (this.platform === "twitch") return "https://player.twitch.tv";
      if (this.platform === "kick") return "https://player.kick.com";
      return "*";
    }

    setupHeaderDrag() {
      let isDragging = false;
      let hasMoved = false;
      let isTiledDrag = false;
      let currentDropTarget = null;
      let startX = 0, startY = 0;
      let initLeft = 0, initTop = 0;
      let cachedWidth = 0, cachedHeight = 0;
      let cachedTileRects = null;

      const onPointerMove = (e) => {
        if (!isDragging) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;

        if (!hasMoved) {
          if (Math.hypot(dx, dy) < 6) return;
          hasMoved = true;
          this.header.classList.add("sp-dragging");
          document.body.classList.add("sp-dragging-active");

          if (isTiledDrag) {
            this.container.classList.add("sp-drag-source");
            this.core.closeAllSlotPickers();
            cachedTileRects = [];
            for (const otherWin of this.core.pinnedWindows) {
              if (otherWin === this || !otherWin.container || !otherWin.container.classList.contains("sp-tiled")) continue;
              cachedTileRects.push({
                win: otherWin,
                rect: otherWin.container.getBoundingClientRect()
              });
            }
          } else {
            if (this.core.isTiled) {
              this.core.isTiled = false;
              this.core.updateTiledLayout();
            }
            if (!this.isPinned) {
              this.core.promoteToPinned(this);
            }
            cachedWidth = this.container.offsetWidth;
            cachedHeight = this.container.offsetHeight;
          }
        }

        if (isTiledDrag) {
          const x = e.clientX;
          const y = e.clientY;
          let foundTarget = null;
          if (cachedTileRects) {
            for (let i = 0; i < cachedTileRects.length; i++) {
              const entry = cachedTileRects[i];
              const r = entry.rect;
              if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
                foundTarget = entry.win;
                break;
              }
            }
          }

          if (foundTarget !== currentDropTarget) {
            if (currentDropTarget) {
              currentDropTarget.container.classList.remove("sp-drop-target");
            }
            currentDropTarget = foundTarget;
            if (currentDropTarget) {
              currentDropTarget.container.classList.add("sp-drop-target");
            }
          }
        } else {
          const clampedX = Math.max(4, Math.min(window.innerWidth - cachedWidth - 4, initLeft + dx));
          const clampedY = Math.max(4, Math.min(window.innerHeight - cachedHeight - 4, initTop + dy));
          this.container.style.left = `${clampedX}px`;
          this.container.style.top = `${clampedY}px`;
        }
      };

      const onPointerEnd = (e) => {
        if (!isDragging) return;
        isDragging = false;
        cachedTileRects = null;

        try {
          if (this.header.hasPointerCapture(e.pointerId)) {
            this.header.releasePointerCapture(e.pointerId);
          }
        } catch (_) {}

        this.header.classList.remove("sp-dragging");
        this.container.classList.remove("sp-drag-source");
        document.body.classList.remove("sp-dragging-active");

        this.header.removeEventListener("pointermove", onPointerMove);
        this.header.removeEventListener("pointerup", onPointerEnd);
        this.header.removeEventListener("pointercancel", onPointerEnd);

        for (const w of this.core.pinnedWindows) {
          if (w.container) w.container.classList.remove("sp-drop-target");
        }

        if (isTiledDrag && hasMoved && currentDropTarget) {
          const target = currentDropTarget;
          currentDropTarget = null;
          this.core.swapPinnedWindows(this, target);
        }

        currentDropTarget = null;
        hasMoved = false;
        isTiledDrag = false;
      };

      this.header.addEventListener("pointerdown", (e) => {
        if (
          e.target.closest(".sp-header-right") ||
          e.target.closest("button") ||
          e.target.closest("input") ||
          e.target.closest(".sp-volume-group") ||
          e.target.closest(".sp-slot-picker") ||
          e.button !== 0
        ) {
          return;
        }
        isDragging = true;
        hasMoved = false;
        isTiledDrag = this.core.isTiled && this.container.classList.contains("sp-tiled") && this.core.pinnedWindows.size >= 2;
        currentDropTarget = null;
        startX = e.clientX;
        startY = e.clientY;

        const rect = this.container.getBoundingClientRect();
        initLeft = rect.left;
        initTop = rect.top;

        this.core.bringToFront(this);

        try {
          this.header.setPointerCapture(e.pointerId);
        } catch (_) {}

        this.header.addEventListener("pointermove", onPointerMove);
        this.header.addEventListener("pointerup", onPointerEnd);
        this.header.addEventListener("pointercancel", onPointerEnd);
      });
    }

    openSlotPicker() {
      if (!this.slotPicker) return;
      this.core.closeAllSlotPickers(this);
      const pinned = Array.from(this.core.pinnedWindows);
      const currentSlot = pinned.indexOf(this);
      this.slotBtns.forEach((btn) => {
        const slotIdx = parseInt(btn.dataset.slot, 10);
        btn.classList.toggle("sp-slot-current", slotIdx === currentSlot);
      });
      this.slotPicker.classList.add("sp-visible");
      if (this.swapBtn) {
        this.swapBtn.classList.add("sp-swap-active");
      }
    }

    closeSlotPicker() {
      if (this.slotPicker) {
        this.slotPicker.classList.remove("sp-visible");
      }
      if (this.swapBtn) {
        this.swapBtn.classList.remove("sp-swap-active");
      }
    }

    toggleSlotPicker() {
      if (this.isSlotPickerOpen()) {
        this.closeSlotPicker();
      } else {
        this.openSlotPicker();
      }
    }

    isSlotPickerOpen() {
      return !!(this.slotPicker && this.slotPicker.classList.contains("sp-visible"));
    }

    applySize(width) {
      const numW = Number(width);
      const clampedWidth = Math.max(280, Math.min(1280, isNaN(numW) ? 480 : numW));
      this.width = clampedWidth;
      this.container.style.width = `${clampedWidth}px`;

      const currentPreset = SIZE_PRESETS.find((p) => Math.abs(p.width - clampedWidth) < 30);
      const label = currentPreset ? `${currentPreset.label} ${clampedWidth}p` : `${clampedWidth}p`;
      this.sizeBtn.textContent = label;
    }

    cycleSize() {
      let nextPreset = SIZE_PRESETS[0];
      for (let i = 0; i < SIZE_PRESETS.length; i++) {
        if (SIZE_PRESETS[i].width > this.width + 10) {
          nextPreset = SIZE_PRESETS[i];
          break;
        }
      }
      this.applySize(nextPreset.width);
      this.core.config.previewWidth = nextPreset.width;
      try {
        storageApi.local.set({ previewWidth: nextPreset.width });
      } catch (_) {}
    }

    updateAudioButtonUI() {
      if (!this.audioBtn || !this.volumeSlider) return;

      const pct = Math.round(this.currentVolume * 100);
      const mutedState = this.isMuted || this.currentVolume <= 0;

      if (mutedState) {
        this.audioBtn.classList.remove("sp-audio-active");
        this.audioBtn.title = "Unmute (M)";
        this.volumeGroup.classList.remove("sp-unmuted");
        if (Number(this.volumeSlider.value) !== 0) {
          this.volumeSlider.value = 0;
        }
        this.volumeSlider.title = `Muted (${pct}%)`;
      } else {
        this.audioBtn.classList.add("sp-audio-active");
        this.audioBtn.title = "Mute (M)";
        this.volumeGroup.classList.add("sp-unmuted");
        this.volumeGroup.style.setProperty("--vol-fill", `${pct}%`);
        if (Number(this.volumeSlider.value) !== pct) {
          this.volumeSlider.value = pct;
        }
        this.volumeSlider.title = `Volume: ${pct}%`;
      }
    }

    updatePinButtonUI() {
      if (!this.pinBtn) return;
      this.pinBtn.classList.toggle("sp-pinned-active", this.isPinned);
      this.pinBtn.title = this.isPinned ? "Unpin / Close (P)" : "Pin / Detach (P)";
      if (!this.isPinned) {
        this.pinBtn.style.color = "";
      }
    }

    sendAudioMessage() {
      if (!this.channel || !this.iframe || !this.iframe.contentWindow) return;
      const targetOrigin = this.getPlayerTargetOrigin();
      try {
        this.iframe.contentWindow.postMessage({
          type: "PREVIEW_AUDIO_TOGGLE",
          muted: this.isMuted,
          volume: this.currentVolume
        }, targetOrigin);

        if (this.usingFallbackEmbed && this.platform === "twitch") {
          this.iframe.contentWindow.postMessage({
            eventName: 10, // SetMuted
            params: this.isMuted,
            namespace: "twitch-embed-player-proxy"
          }, targetOrigin);
          this.iframe.contentWindow.postMessage({
            eventName: 11, // SetVolume
            params: this.currentVolume,
            namespace: "twitch-embed-player-proxy"
          }, targetOrigin);
          if (!this.isMuted) {
            this.iframe.contentWindow.postMessage({
              eventName: 3, // Play
              params: null,
              namespace: "twitch-embed-player-proxy"
            }, targetOrigin);
          }
        }
      } catch (_) {}
    }

    toggleAudio() {
      this.hasUserAdjustedAudio = true;
      if (this.isMuted) {
        this.isMuted = false;
        if (!this.currentVolume || this.currentVolume <= 0) {
          this.currentVolume = this.core.config.defaultVolume || 0.8;
        }
      } else {
        this.isMuted = true;
      }
      this.updateAudioButtonUI();
      this.sendAudioMessage();
    }

    handlePinClick() {
      if (this.isPinned) {
        this.core.removePinnedWindow(this);
      } else {
        this.core.promoteToPinned(this);
      }
    }

    handleClose() {
      if (this.isPinned) {
        this.core.removePinnedWindow(this);
      } else {
        this.core.hideHoverPreview(true);
      }
    }

    buildPlayerUrl(platform, channel, forceEmbed = false) {
      const qMode = this.core.config.previewQualityMode || "fast";
      const qTarget = this.isPinned ? "chunked" : (qMode === "auto" ? "auto" : "480p");
      const qualityParams = `qualityMode=${encodeURIComponent(qMode)}&pinned=${this.isPinned}&quality=${encodeURIComponent(qTarget)}`;

      if (!forceEmbed && EXTENSION_PLAYER_URL) {
        return `${EXTENSION_PLAYER_URL}?platform=${encodeURIComponent(platform)}&channel=${encodeURIComponent(channel)}&muted=${this.isMuted}&volume=${this.currentVolume}&${qualityParams}`;
      }

      if (platform === "twitch") {
        const host = window.location.hostname || "twitch.tv";
        const parentParam = host !== "twitch.tv"
          ? `parent=${encodeURIComponent(host)}&parent=twitch.tv`
          : "parent=twitch.tv";
        return `https://player.twitch.tv/?channel=${encodeURIComponent(channel)}&${parentParam}&muted=${this.isMuted}&volume=${this.currentVolume}&controls=false&${qualityParams}`;
      } else if (platform === "kick") {
        return `https://player.kick.com/${encodeURIComponent(channel)}?autoplay=true&muted=${this.isMuted}&volume=${this.currentVolume}&${qualityParams}`;
      }
      return "about:blank";
    }

    fallbackToEmbed() {
      if (this.usingFallbackEmbed || !this.channel || !this.platform || !this.iframe) return;
      this.usingFallbackEmbed = true;
      this.fastPlayerReady = false;
      this.awaitingNewFrame = true;
      this.clearAudioSyncTimers();
      this.clearLoaderFallbackTimer();
      if (this.loader) this.loader.classList.remove("sp-loaded");
      this.iframe.src = this.buildPlayerUrl(this.platform, this.channel, true);
    }

    sendQualityMessage(quality) {
      if (!this.channel || !this.iframe || !this.iframe.contentWindow) return;
      try {
        const qMode = this.core.config.previewQualityMode || "fast";
        const target = quality || (this.isPinned ? "chunked" : (qMode === "auto" ? "auto" : "480p"));
        this.iframe.contentWindow.postMessage({
          type: "PREVIEW_SET_QUALITY",
          qualityMode: qMode,
          quality: target
        }, this.getPlayerTargetOrigin());
      } catch (_) {}
    }

    updateQualityBadge(label, loadTimeSec = null) {
      if (!this.qualityBadgeEl || !label) return;
      if (this.core.config.showStatsBadge === false) {
        this.qualityBadgeEl.style.display = "none";
        return;
      }
      this.qualityBadgeEl.style.display = "";
      const cleanLabel = String(label).trim();
      this.currentQualityLabel = cleanLabel;
      if (loadTimeSec) {
        this.lastReportedLoadTime = loadTimeSec;
      }
      const timeToUse = loadTimeSec || this.lastReportedLoadTime;
      const qMode = this.core.config.previewQualityMode || "fast";
      let modeDesc = "";
      if (qMode === "fast") {
        modeDesc = "Lite (480p) - Low bandwidth for multiple streams / slower connections";
      } else if (qMode === "dynamic") {
        modeDesc = "Dynamic - 480p preview, auto-upgrades to Source after 3.5s";
      } else {
        modeDesc = "Auto - Adaptive bitrate (1080p source)";
      }

      if (timeToUse) {
        this.qualityBadgeEl.textContent = `${cleanLabel} · ${timeToUse}s`;
        this.qualityBadgeEl.title = `${modeDesc} (Loaded in ${timeToUse}s)`;
      } else {
        this.qualityBadgeEl.textContent = cleanLabel;
        this.qualityBadgeEl.title = modeDesc;
      }

      const lower = cleanLabel.toLowerCase();
      const isSource = lower === "source" || cleanLabel === "1080p" || cleanLabel === "1440p" || cleanLabel === "2160p";
      this.qualityBadgeEl.classList.toggle("source", isSource);
    }

    show(platform, channel, x, y, initialMuted = undefined, initialVolume = undefined, streamTitle = "") {
      this.clearAudioSyncTimers();
      this.clearLoaderFallbackTimer();
      this.channel = channel;
      this.platform = platform;
      this.streamTitle = streamTitle || "";
      if (initialMuted !== undefined) {
        this.isMuted = initialMuted;
        this.hasUserAdjustedAudio = true;
      } else if (!this.hasUserAdjustedAudio) {
        this.isMuted = this.core.config.defaultMuted;
      }

      if (initialVolume !== undefined) {
        this.currentVolume = initialVolume;
        this.hasUserAdjustedAudio = true;
      } else if (!this.hasUserAdjustedAudio) {
        this.currentVolume = this.core.config.defaultVolume;
      }

      this.updateAudioButtonUI();
      this.updatePinButtonUI();

      this.dot.className = `sp-dot ${platform}`;
      this.channelNameEl.className = `sp-channel-name ${platform}`;
      this.channelNameEl.textContent = channel;
      this.showStartTime = performance.now();
      this.lastReportedLoadTime = null;
      if (this.streamTitleEl) {
        this.streamTitleEl.textContent = this.streamTitle ? `· ${this.streamTitle}` : "";
        this.streamTitleEl.title = this.streamTitle || "";
      }

      const qMode = this.core.config.previewQualityMode || "fast";
      if (this.isPinned) {
        this.updateQualityBadge("Source");
      } else if (qMode === "fast" || qMode === "dynamic") {
        this.updateQualityBadge("480p");
      } else {
        this.updateQualityBadge("Auto");
      }

      this.container.style.left = `${Math.round(x)}px`;
      this.container.style.top = `${Math.round(y)}px`;

      this.loader.classList.remove("sp-loaded");
      this.awaitingNewFrame = true;
      const qModeForLoad = this.core.config.previewQualityMode || "fast";
      const qTargetForLoad = this.isPinned ? "chunked" : (qModeForLoad === "auto" ? "auto" : "480p");
      const currentSrc = this.iframe.getAttribute("src") || "";

      if (
        !this.usingFallbackEmbed &&
        this.fastPlayerReady &&
        EXTENSION_PLAYER_URL &&
        currentSrc.startsWith(EXTENSION_PLAYER_URL) &&
        this.iframe.contentWindow
      ) {
        try {
          this.iframe.contentWindow.postMessage({
            type: "PREVIEW_LOAD_STREAM",
            platform,
            channel,
            muted: this.isMuted,
            volume: this.currentVolume,
            qualityMode: qModeForLoad,
            pinned: this.isPinned,
            quality: qTargetForLoad
          }, EXTENSION_ORIGIN);
        } catch (_) {
          this.fastPlayerReady = false;
          this.iframe.src = this.buildPlayerUrl(platform, channel, false);
        }
      } else {
        this.usingFallbackEmbed = false;
        this.fastPlayerReady = false;
        this.iframe.src = this.buildPlayerUrl(platform, channel, false);
      }

      this.container.classList.add("sp-visible");
      this.core.bringToFront(this);
      if (!this.isPinned) {
        this.core.updateHoverBorder();
      }
    }

    updateStreamTitle(title) {
      this.streamTitle = title || "";
      if (this.streamTitleEl) {
        this.streamTitleEl.textContent = this.streamTitle ? `· ${this.streamTitle}` : "";
        this.streamTitleEl.title = this.streamTitle || "";
      }
    }

    destroy() {
      this.clearAudioSyncTimers();
      this.clearLoaderFallbackTimer();
      this.channel = null;
      this.platform = null;
      this.usingFallbackEmbed = false;
      this.fastPlayerReady = false;
      if (this.iframe) {
        this.iframe.src = "about:blank";
      }
      if (this.container && this.container.parentNode) {
        this.container.parentNode.removeChild(this.container);
      }
      this.iframe = null;
      this.container = null;
    }
  }

  class StreamPreviewCore {
    constructor() {
      this.config = {
        enabledTwitch: true,
        enabledKick: true,
        previewWidth: 480,
        hoverDelayMs: 300,
        defaultMuted: true,
        defaultVolume: 0.8,
        previewQualityMode: "fast",
        showStatsBadge: true,
        sidebarOnly: true,
        hoverBorderEnabled: true,
        tiledBorderEnabled: true,
        tiledBorderMode: "distinct",
        tiledBorderCustomColor: "#9146ff"
      };

      this.hoverWindow = null;
      this.pinnedWindows = new Set();
      this.activeWindow = null;
      this.isTiled = false;
      this.topZIndex = 2147483640;
      this.savedHostVideoState = null;
      this.tiledBackdrop = null;
      this.windowTemplate = null;
      this.preconnectInjected = false;
      this.cachedTopNavOffset = null;

      this.enterTimer = null;
      this.leaveTimer = null;
      this.cleanupTimer = null;
      this.pendingPreview = null;

      this.initStorage();
    }

    getWindowTemplate() {
      if (!this.windowTemplate) {
        this.windowTemplate = buildWindowTemplate();
      }
      return this.windowTemplate;
    }

    ensurePreconnect() {
      if (this.preconnectInjected || !document.head) return;
      const host = window.location.hostname;
      const origins = [];
      if ((host === "twitch.tv" || host.endsWith(".twitch.tv")) && this.config.enabledTwitch) {
        origins.push("https://player.twitch.tv", "https://assets.twitch.tv");
      } else if ((host === "kick.com" || host.endsWith(".kick.com")) && this.config.enabledKick) {
        origins.push("https://player.kick.com");
      }
      if (origins.length === 0) return;

      this.preconnectInjected = true;
      for (let i = 0; i < origins.length; i++) {
        const origin = origins[i];
        try {
          if (!document.querySelector(`link[rel="dns-prefetch"][href^="${origin}"]`)) {
            const dnsPrefetch = document.createElement("link");
            dnsPrefetch.rel = "dns-prefetch";
            dnsPrefetch.href = origin;
            document.head.appendChild(dnsPrefetch);
          }
          if (!document.querySelector(`link[rel="preconnect"][href^="${origin}"]`)) {
            const preconnect = document.createElement("link");
            preconnect.rel = "preconnect";
            preconnect.href = origin;
            document.head.appendChild(preconnect);
          }
        } catch (_) {}
      }
    }

    findWindowBySource(source) {
      if (!source) return null;
      if (this.hoverWindow && this.hoverWindow.iframe && this.hoverWindow.iframe.contentWindow === source) {
        return this.hoverWindow;
      }
      for (const win of this.pinnedWindows) {
        if (win.iframe && win.iframe.contentWindow === source) {
          return win;
        }
      }
      return null;
    }

    async initStorage() {
      try {
        const stored = await storageApi.local.get(null);
        if (stored) {
          this.config = { ...this.config, ...stored };
        }
      } catch (_) {}

      const numW = Number(this.config.previewWidth);
      this.config.previewWidth = (!isNaN(numW) && numW >= 280) ? numW : 480;

      this.ensurePreconnect();

      if (storageApi.onChanged) {
        storageApi.onChanged.addListener((changes, area) => {
          if (area !== "local") return;
          for (const [key, change] of Object.entries(changes)) {
            this.config[key] = change.newValue;
          }
          if (changes.enabledTwitch || changes.enabledKick) {
            this.ensurePreconnect();
          }
          if (changes.showStatsBadge !== undefined) {
            const show = changes.showStatsBadge.newValue !== false;
            if (this.hoverWindow && this.hoverWindow.qualityBadgeEl) {
              this.hoverWindow.qualityBadgeEl.style.display = show ? "" : "none";
            }
            for (const win of this.pinnedWindows) {
              if (win.qualityBadgeEl) {
                win.qualityBadgeEl.style.display = show ? "" : "none";
              }
            }
          }
          if (changes.previewQualityMode) {
            const newMode = changes.previewQualityMode.newValue;
            if (this.hoverWindow && this.hoverWindow.channel) {
              this.hoverWindow.sendQualityMessage(newMode === "auto" ? "auto" : "480p");
            }
          }
          if (changes.previewWidth && !this.isTiled) {
            const wVal = Number(this.config.previewWidth);
            if (!isNaN(wVal) && wVal >= 280) {
              if (this.hoverWindow) this.hoverWindow.applySize(wVal);
              for (const win of this.pinnedWindows) {
                win.applySize(wVal);
              }
            }
          }
          if (
            changes.hoverBorderEnabled ||
            changes.tiledBorderEnabled ||
            changes.tiledBorderMode ||
            changes.tiledBorderCustomColor
          ) {
            this.updateHoverBorder();
            if (this.isTiled) {
              this.updateTiledLayout();
            } else {
              this.updatePinnedBorders();
            }
          }
        });
      }

      document.addEventListener("pointerdown", (e) => {
        if (!e.target.closest(".sp-slot-picker") && !e.target.closest(".sp-btn-swap")) {
          this.closeAllSlotPickers();
        }
      });

      let resizeRafId = null;
      let resizeEndTimer = null;
      window.addEventListener("resize", () => {
        this.cachedTopNavOffset = null;
        if (!this.isTiled) return;
        document.body.classList.add("sp-resizing");
        if (resizeEndTimer) clearTimeout(resizeEndTimer);
        resizeEndTimer = setTimeout(() => {
          resizeEndTimer = null;
          document.body.classList.remove("sp-resizing");
        }, 120);
        if (resizeRafId !== null) return;
        resizeRafId = requestAnimationFrame(() => {
          resizeRafId = null;
          if (this.isTiled) {
            this.updateTiledLayout();
          }
        });
      }, { passive: true });

      window.addEventListener("message", (e) => {
        if (!ALLOWED_PLAYER_ORIGINS.has(e.origin)) return;
        const data = e.data;
        if (!data || typeof data !== "object") return;

        const win = this.findWindowBySource(e.source);
        if (!win) return;

        if (data.type !== "PREVIEW_KEY_ACTION") {
          if (!win.channel) {
            return;
          }
          if (data.channel && data.channel.toLowerCase() !== win.channel.toLowerCase()) {
            return;
          }
          if (data.platform && win.platform && data.platform !== win.platform) {
            return;
          }
        }

        if (data.type === "PREVIEW_FALLBACK_EMBED") {
          win.fallbackToEmbed();
        } else if (data.type === "PREVIEW_STATUS_READY") {
          win.markFrameLoaded();
        } else if (data.type === "PREVIEW_FRAME_READY") {
          win.awaitingNewFrame = false;
          win.sendAudioMessage();
          if (win.platform === "twitch" && win.usingFallbackEmbed) {
            if (win.isPinned) {
              win.sendQualityMessage("chunked");
            } else {
              const qMode = this.config.previewQualityMode || "fast";
              win.sendQualityMessage(qMode === "auto" ? "auto" : "480p");
            }
          }
        } else if (win.awaitingNewFrame && data.type !== "PREVIEW_KEY_ACTION") {
          return;
        } else if (data.type === "PREVIEW_FIRST_FRAME") {
          win.markFrameLoaded();
          const totalMs = win.showStartTime
            ? Math.round(performance.now() - win.showStartTime)
            : data.loadTimeMs;
          const totalSec = (totalMs / 1000).toFixed(2);
          win.lastReportedLoadTime = totalSec;
          const currentLabel = data.label || win.currentQualityLabel || "Ready";
          win.updateQualityBadge(currentLabel, totalSec);
        } else if (data.type === "PREVIEW_RESOLUTION_UPDATE") {
          if (data.videoHeight > 0) {
            win.markFrameLoaded();
          }
          if (data.label) {
            win.updateQualityBadge(data.label, win.lastReportedLoadTime);
          }
        } else if (data.type === "PREVIEW_QUALITY_CONFIRMED") {
          const label = data.quality === "chunked" ? "Source" : (data.quality || "Auto");
          win.updateQualityBadge(label, win.lastReportedLoadTime);
        } else if (data.type === "PREVIEW_AUDIO_STATE") {
          win.isMuted = !!data.muted;
          if (typeof data.volume === "number") {
            win.currentVolume = data.volume;
          }
          win.updateAudioButtonUI();
        } else if (data.type === "PREVIEW_KEY_ACTION") {
          this.handleKeyAction(data.key, win);
        }
      });

      window.addEventListener("keydown", (e) => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : "";
        if (tag === "input" || tag === "textarea" || tag === "select" || (e.target && e.target.isContentEditable)) return;

        const handled = this.handleKeyAction(e.key);
        if (handled) {
          e.preventDefault();
        }
      });

      const hideOnOutsideAction = (e) => {
        if (e.target && e.target.closest && e.target.closest(".sp-window")) {
          return;
        }
        this.clearEnterTimer();
        this.pendingPreview = null;
        if (this.hoverWindow && this.hoverWindow.container && this.hoverWindow.container.classList.contains("sp-visible")) {
          this.hideHoverPreview(true);
        }
      };

      document.addEventListener("click", hideOnOutsideAction, { capture: true });
      document.addEventListener("auxclick", hideOnOutsideAction, { capture: true });
      document.addEventListener("fullscreenchange", () => {
        if (document.fullscreenElement) {
          this.hideHoverPreview(true);
        }
      });

      let lastNavUrl = window.location.href;
      const checkUrlChange = () => {
        if (window.location.href !== lastNavUrl) {
          lastNavUrl = window.location.href;
          this.cachedTopNavOffset = null;
          this.hideHoverPreview(true);
          if (this.pinnedWindows.size > 0) {
            this.updatePlayTogetherButtons();
          }
        }
      };
      window.addEventListener("popstate", checkUrlChange);
      setInterval(checkUrlChange, 1000);
    }

    handleKeyAction(key, sourceWin = null) {
      const hoverActive = !!(
        this.hoverWindow &&
        this.hoverWindow.container &&
        this.hoverWindow.container.classList.contains("sp-visible")
      );
      const activeWin = sourceWin || (hoverActive ? this.hoverWindow : (this.activeWindow || Array.from(this.pinnedWindows).pop()));

      if (!activeWin && !this.isTiled) return false;

      if (key === "Escape") {
        let pickerClosed = false;
        for (const win of this.pinnedWindows) {
          if (win.isSlotPickerOpen && win.isSlotPickerOpen()) {
            win.closeSlotPicker();
            pickerClosed = true;
          }
        }
        if (pickerClosed) return true;

        if (this.isTiled) {
          this.togglePlayTogether();
          return true;
        }
        if (activeWin) {
          activeWin.handleClose();
          return true;
        }
        return false;
      }

      if (key === "m" || key === "M") {
        if (activeWin) {
          activeWin.toggleAudio();
          return true;
        }
        return false;
      }

      if (key === "p" || key === "P") {
        if (activeWin) {
          activeWin.handlePinClick();
          return true;
        }
        return false;
      }

      if (key === "t" || key === "T") {
        if (this.pinnedWindows.size >= 2 || this.canTileWithPageStream() || this.isTiled) {
          this.togglePlayTogether();
          return true;
        }
        return false;
      }

      if (key === "s" || key === "S") {
        if (this.isTiled && this.pinnedWindows.size >= 2) {
          const preferred = (sourceWin && this.pinnedWindows.has(sourceWin)) ? sourceWin : this.activeWindow;
          const targetWin = (preferred && this.pinnedWindows.has(preferred))
            ? preferred
            : Array.from(this.pinnedWindows)[0];
          if (targetWin) {
            this.handleSwapWindow(targetWin);
            return true;
          }
        }
        return false;
      }

      if (key === "1" || key === "2" || key === "3" || key === "4") {
        if (this.isTiled && this.pinnedWindows.size >= 4) {
          const preferred = (sourceWin && this.pinnedWindows.has(sourceWin)) ? sourceWin : this.activeWindow;
          const targetWin = (preferred && this.pinnedWindows.has(preferred))
            ? preferred
            : Array.from(this.pinnedWindows)[0];
          if (targetWin) {
            const slotIdx = parseInt(key, 10) - 1;
            this.moveStreamToSlot(targetWin, slotIdx);
            return true;
          }
        }
        return false;
      }

      return false;
    }

    bringToFront(win) {
      if (!win || !win.container) return;
      if (!win.isPinned) {
        win.container.style.zIndex = "2147483647";
        this.activeWindow = win;
        return;
      }
      this.topZIndex++;
      if (this.topZIndex >= 2147483646) {
        const sorted = Array.from(this.pinnedWindows).sort((a, b) => {
          const zA = parseInt(a.container.style.zIndex, 10) || 2147483640;
          const zB = parseInt(b.container.style.zIndex, 10) || 2147483640;
          return zA - zB;
        });
        let base = 2147483640;
        sorted.forEach((w) => {
          w.container.style.zIndex = base++;
        });
        this.topZIndex = base;
      }
      win.container.style.zIndex = this.topZIndex;
      this.activeWindow = win;
    }

    ensureHoverWindow() {
      if (!this.hoverWindow || !this.hoverWindow.container) {
        this.hoverWindow = new PreviewWindow(this, false);
      }
      return this.hoverWindow;
    }

    promoteToPinned(previewWin) {
      this.clearLeaveTimer();
      this.clearCleanupTimer();
      previewWin.isPinned = true;
      previewWin.container.classList.add("sp-pinned-window");
      previewWin.updatePinButtonUI();
      this.bringToFront(previewWin);
      previewWin.sendQualityMessage("chunked");
      previewWin.updateQualityBadge("Source");

      this.pinnedWindows.add(previewWin);

      if (this.hoverWindow === previewWin) {
        this.hoverWindow = null;
      }

      this.updatePlayTogetherButtons();

      if (this.isTiled) {
        this.updateTiledLayout();
      } else {
        this.updatePinnedBorders();
      }
    }

    removePinnedWindow(previewWin) {
      const wasAuto = previewWin.isAutoMainStream;
      const previewAudio = wasAuto ? { muted: previewWin.isMuted, volume: previewWin.currentVolume } : null;
      this.pinnedWindows.delete(previewWin);
      if (this.activeWindow === previewWin) {
        this.activeWindow = null;
      }
      previewWin.destroy();
      this.updatePinnedBorders();

      if (wasAuto && !this.isTiled) {
        this.resumeHostStream(previewAudio);
      } else if (wasAuto && previewAudio && this.savedHostVideoState) {
        this.savedHostVideoState.muted = previewAudio.muted;
        this.savedHostVideoState.volume = previewAudio.volume;
      }

      if (this.isTiled) {
        let remainingAuto = null;
        for (const win of this.pinnedWindows) {
          if (win.isAutoMainStream) {
            remainingAuto = win;
            break;
          }
        }
        if (this.pinnedWindows.size < 2 || (this.pinnedWindows.size === 1 && remainingAuto)) {
          if (remainingAuto) {
            const autoAudio = {
              muted: remainingAuto.isMuted,
              volume: remainingAuto.currentVolume
            };
            this.pinnedWindows.delete(remainingAuto);
            remainingAuto.destroy();
            this.resumeHostStream(autoAudio);
          } else {
            this.resumeHostStream();
          }
          this.isTiled = false;
        }
      }

      this.updateTiledLayout();
      this.updatePlayTogetherButtons();
    }

    togglePlayTogether() {
      if (!this.isTiled && this.canTileWithPageStream()) {
        const pageStream = this.getPageStreamInfo();
        const existingWins = Array.from(this.pinnedWindows);
        this.pauseHostStream();

        const mainWin = new PreviewWindow(this, true);
        mainWin.isAutoMainStream = true;
        const initMuted = this.savedHostVideoState ? this.savedHostVideoState.muted : false;
        const initVolume = this.savedHostVideoState ? this.savedHostVideoState.volume : (this.config.defaultVolume || 0.8);
        mainWin.show(pageStream.platform, pageStream.channel, 0, 0, initMuted, initVolume);

        const reordered = [mainWin, ...existingWins];
        this.pinnedWindows.clear();
        for (const w of reordered) this.pinnedWindows.add(w);

        this.isTiled = true;
        this.updateTiledLayout();
        this.updatePlayTogetherButtons();
        for (const w of this.pinnedWindows) {
          w.sendQualityMessage("chunked");
        }
        return;
      }

      if (!this.isTiled && this.pinnedWindows.size < 2) return;

      if (this.isTiled) {
        let autoWin = null;
        for (const win of this.pinnedWindows) {
          if (win.isAutoMainStream) {
            autoWin = win;
            break;
          }
        }
        if (autoWin) {
          const autoAudio = {
            muted: autoWin.isMuted,
            volume: autoWin.currentVolume
          };
          this.pinnedWindows.delete(autoWin);
          autoWin.destroy();
          this.resumeHostStream(autoAudio);
        } else {
          this.resumeHostStream();
        }
        this.isTiled = false;
        this.updateTiledLayout();
        this.updatePlayTogetherButtons();
        return;
      }

      if (this.getPageStreamInfo()) {
        this.pauseHostStream();
      }

      this.isTiled = true;
      this.updateTiledLayout();
      this.updatePlayTogetherButtons();
    }

    closeAllSlotPickers(exceptWin = null) {
      for (const win of this.pinnedWindows) {
        if (win !== exceptWin && win.closeSlotPicker) {
          win.closeSlotPicker();
        }
      }
    }

    reorderPinnedWindows(newList) {
      this.closeAllSlotPickers();
      this.pinnedWindows.clear();
      for (const w of newList) {
        this.pinnedWindows.add(w);
      }
      if (this.isTiled) {
        this.updateTiledLayout();
      } else {
        this.updatePinnedBorders();
      }
    }

    swapPinnedWindows(winA, winB) {
      if (!this.isTiled || !winA || !winB || winA === winB) return;
      const pinned = Array.from(this.pinnedWindows);
      const idxA = pinned.indexOf(winA);
      const idxB = pinned.indexOf(winB);
      if (idxA === -1 || idxB === -1) return;
      pinned[idxA] = winB;
      pinned[idxB] = winA;
      this.reorderPinnedWindows(pinned);
    }

    moveStreamToSlot(win, targetSlot) {
      if (!this.isTiled || this.pinnedWindows.size < 2) return;
      const pinned = Array.from(this.pinnedWindows);
      const maxTiled = Math.min(4, pinned.length);
      const currentIdx = pinned.indexOf(win);
      if (currentIdx === -1 || targetSlot < 0 || targetSlot >= maxTiled) return;
      if (currentIdx === targetSlot) return;
      const otherWin = pinned[targetSlot];
      pinned[currentIdx] = otherWin;
      pinned[targetSlot] = win;
      this.reorderPinnedWindows(pinned);
    }

    handleSwapWindow(win) {
      if (!this.isTiled || this.pinnedWindows.size < 2) return;
      const pinned = Array.from(this.pinnedWindows);
      const idx = pinned.indexOf(win);
      if (idx === -1 || idx >= 4) return;

      const tiledCount = Math.min(4, pinned.length);
      if (tiledCount === 2) {
        const nextOrder = [pinned[1], pinned[0], ...pinned.slice(2)];
        this.reorderPinnedWindows(nextOrder);
      } else if (tiledCount === 3) {
        if (idx === 0) {
          const nextOrder = [pinned[0], pinned[2], pinned[1], ...pinned.slice(3)];
          this.reorderPinnedWindows(nextOrder);
        } else {
          const nextOrder = [...pinned];
          nextOrder[0] = win;
          nextOrder[idx] = pinned[0];
          this.reorderPinnedWindows(nextOrder);
        }
      } else if (tiledCount >= 4) {
        win.toggleSlotPicker();
      }
    }

    getPageStreamInfo() {
      const host = window.location.hostname;
      let platform = null;
      if (host === "twitch.tv" || host.endsWith(".twitch.tv")) {
        platform = "twitch";
      } else if (host === "kick.com" || host.endsWith(".kick.com")) {
        platform = "kick";
      }
      if (!platform) return null;

      const parts = window.location.pathname.split("/").filter(Boolean);
      if (parts.length !== 1) return null;

      const channel = parts[0].toLowerCase();
      if (NON_CHANNEL_PATHS.has(channel)) return null;

      if (platform === "twitch" && !/^[a-zA-Z0-9_]{3,25}$/.test(channel)) return null;
      if (platform === "kick" && !/^[a-zA-Z0-9_\-\.]{3,30}$/.test(channel)) return null;

      return { platform, channel };
    }

    canTileWithPageStream() {
      if (this.isTiled || this.pinnedWindows.size < 1 || this.pinnedWindows.size > 3) return false;
      const pageStream = this.getPageStreamInfo();
      if (!pageStream) return false;
      for (const win of this.pinnedWindows) {
        if (win.channel && win.channel.toLowerCase() === pageStream.channel.toLowerCase()) {
          return false;
        }
      }
      return true;
    }

    getHostVideoElement() {
      return document.querySelector(
        ".video-player__container video, [data-a-target='video-player'] video, .channel-root video, #channel-player video, video"
      );
    }

    getHostAudioState() {
      let isMuted = true;
      let volume = 0.8;

      const video = this.getHostVideoElement();
      if (video) {
        isMuted = video.muted;
        volume = (typeof video.volume === "number" && !isNaN(video.volume)) ? video.volume : 0.8;
      }

      const muteBtn = document.querySelector('button[data-a-target="player-mute-unmute-button"]');
      if (muteBtn) {
        const label = (muteBtn.getAttribute("aria-label") || muteBtn.textContent || "").toLowerCase();
        if (label.includes("mute") && !label.includes("unmute")) {
          isMuted = false;
        } else if (label.includes("unmute")) {
          isMuted = true;
        }
      }

      if (video && video.muted === false) {
        isMuted = false;
      }

      if (volume <= 0) {
        isMuted = true;
      }

      return { muted: isMuted, volume: Math.max(0, Math.min(1, volume)) };
    }

    pauseHostStream() {
      const video = this.getHostVideoElement();
      const audioState = this.getHostAudioState();
      this.savedHostVideoState = {
        muted: audioState.muted,
        volume: audioState.volume
      };
      if (video) {
        video.muted = true;
      }
    }

    resumeHostStream(updatedAudioState = null) {
      if (!this.savedHostVideoState && !updatedAudioState) return;
      const targetMuted = updatedAudioState
        ? updatedAudioState.muted
        : (this.savedHostVideoState ? this.savedHostVideoState.muted : false);
      const targetVolume = updatedAudioState
        ? updatedAudioState.volume
        : (this.savedHostVideoState ? this.savedHostVideoState.volume : 0.8);

      const video = this.getHostVideoElement();
      if (video) {
        video.muted = targetMuted;
        video.volume = targetVolume;
      }

      this.savedHostVideoState = null;
    }

    updatePlayTogetherButtons() {
      const canDualWithPage = this.canTileWithPageStream();
      const showBtn = this.pinnedWindows.size >= 2 || canDualWithPage;
      const pageStream = this.getPageStreamInfo();

      for (const win of this.pinnedWindows) {
        if (!win.togetherBtn) continue;
        win.togetherBtn.classList.toggle("sp-visible-btn", showBtn);
        win.togetherBtn.classList.toggle("sp-together-active", this.isTiled);
        if (this.isTiled) {
          win.togetherBtn.title = "Restore Floating Windows (T)";
        } else if (canDualWithPage && pageStream) {
          const totalStreams = this.pinnedWindows.size + 1;
          const label = totalStreams === 2 ? "Dual+" : `Play Together (${totalStreams} Streams)`;
          win.togetherBtn.title = `${label} with Main Stream (${pageStream.channel}) (T)`;
        } else {
          win.togetherBtn.title = "Play Together (Fill Screen) (T)";
        }
      }
    }

    getBorderColor(index = 0, platform = null) {
      const borderMode = this.config.tiledBorderMode || "distinct";
      const customColor = this.config.tiledBorderCustomColor || "#9146ff";
      const DISTINCT_COLORS = ["#9146ff", "#22c55e", "#00e5ff", "#ff7538"];

      if (borderMode === "distinct") {
        if (platform === "kick") return "#22c55e";
        if (platform === "twitch") return "#9146ff";
        return DISTINCT_COLORS[index % DISTINCT_COLORS.length];
      }
      if (borderMode === "custom") return customColor;
      if (borderMode === "green") return "#22c55e";
      if (borderMode === "cyan") return "#00e5ff";
      if (borderMode === "orange") return "#ff7538";
      return "#9146ff";
    }

    updateHoverBorder() {
      if (!this.hoverWindow || !this.hoverWindow.container || this.hoverWindow.isPinned) return;

      const enabled = this.config.hoverBorderEnabled !== false;
      if (enabled) {
        const color = this.getBorderColor(0, this.hoverWindow.platform);
        this.hoverWindow.container.style.setProperty("--sp-hover-border", color);
        this.hoverWindow.container.style.border = `2px solid ${color}`;
        this.hoverWindow.container.style.boxShadow = "0 16px 40px rgba(0, 0, 0, 0.85)";
      } else {
        this.hoverWindow.container.style.removeProperty("--sp-hover-border");
        this.hoverWindow.container.style.border = "1px solid rgba(255, 255, 255, 0.15)";
        this.hoverWindow.container.style.boxShadow = "0 16px 40px rgba(0, 0, 0, 0.85)";
      }
    }

    updatePinnedBorders() {
      const pinned = Array.from(this.pinnedWindows);
      const borderEnabled = this.config.tiledBorderEnabled !== false;

      for (let i = 0; i < pinned.length; i++) {
        const win = pinned[i];
        if (!win || !win.container) continue;
        if (this.isTiled && i < 4) continue;

        if (borderEnabled) {
          const color = this.getBorderColor(i, win.platform);
          win.container.style.setProperty("--sp-pinned-border", color);
          win.container.style.border = `2px solid ${color}`;
          win.container.style.boxShadow = "0 16px 40px rgba(0, 0, 0, 0.85)";
          if (win.pinBtn && win.isPinned) {
            win.pinBtn.style.color = color;
          }
        } else {
          win.container.style.removeProperty("--sp-pinned-border");
          win.container.style.border = "1px solid rgba(255, 255, 255, 0.15)";
          win.container.style.boxShadow = "0 16px 40px rgba(0, 0, 0, 0.85)";
          if (win.pinBtn && win.isPinned) {
            win.pinBtn.style.color = "";
          }
        }
      }
    }

    ensureTiledBackdrop() {
      if (!this.tiledBackdrop) {
        const bd = document.createElement("div");
        bd.className = "sp-tiled-backdrop";
        document.body.appendChild(bd);
        this.tiledBackdrop = bd;
      }
      this.tiledBackdrop.style.display = "block";
    }

    removeTiledBackdrop() {
      if (this.tiledBackdrop) {
        this.tiledBackdrop.style.display = "none";
      }
    }

    restoreFloatingWindow(win) {
      win.container.classList.remove("sp-tiled", "sp-no-gap");
      win.container.style.height = "";
      win.container.style.boxShadow = "";
      win.container.style.border = "";
      win.container.style.borderRadius = "";
      if (win.savedFloatingRect) {
        const savedWidth = parseInt(win.savedFloatingRect.width, 10) || win.width;
        const savedLeft = parseInt(win.savedFloatingRect.left, 10);
        const savedTop = parseInt(win.savedFloatingRect.top, 10);
        win.applySize(savedWidth);
        const estH = Math.round(win.width * 9 / 16) + 34;
        const clampedX = isNaN(savedLeft) ? 16 : Math.max(4, Math.min(window.innerWidth - win.width - 4, savedLeft));
        const clampedY = isNaN(savedTop) ? 60 : Math.max(4, Math.min(window.innerHeight - estH - 4, savedTop));
        win.container.style.left = `${clampedX}px`;
        win.container.style.top = `${clampedY}px`;
        win.savedFloatingRect = null;
      } else {
        win.applySize(win.width);
      }
    }

    updateTiledLayout() {
      const pinned = Array.from(this.pinnedWindows);

      if (!this.isTiled || pinned.length < 2) {
        this.closeAllSlotPickers();
        this.removeTiledBackdrop();
        for (const win of pinned) {
          this.restoreFloatingWindow(win);
        }
        this.updatePinnedBorders();
        this.updatePlayTogetherButtons();
        return;
      }

      this.ensureTiledBackdrop();

      const count = Math.min(4, pinned.length);
      const W = window.innerWidth;
      const H = window.innerHeight;
      const borderEnabled = this.config.tiledBorderEnabled !== false;

      const halfW = Math.floor(W / 2);
      const halfH = Math.floor(H / 2);

      const wCol0 = halfW;
      const wCol1 = W - halfW;
      const hRow0 = halfH;
      const hRow1 = H - halfH;

      for (let i = 0; i < pinned.length; i++) {
        const win = pinned[i];

        if (i >= 4) {
          if (win.container.classList.contains("sp-tiled")) {
            this.restoreFloatingWindow(win);
          }
          continue;
        }

        if (!win.savedFloatingRect) {
          win.savedFloatingRect = {
            left: win.container.style.left,
            top: win.container.style.top,
            width: win.container.style.width,
            height: win.container.style.height
          };
        }

        win.container.classList.add("sp-tiled");
        win.container.classList.toggle("sp-no-gap", !borderEnabled);

        const borderColor = borderEnabled ? this.getBorderColor(i, win.platform) : "";

        if (borderColor) {
          win.container.style.setProperty("--sp-pinned-border", borderColor);
          win.container.style.border = `2px solid ${borderColor}`;
          win.container.style.boxShadow = "none";
          if (win.pinBtn && win.isPinned) {
            win.pinBtn.style.color = borderColor;
          }
        } else {
          win.container.style.removeProperty("--sp-pinned-border");
          win.container.style.border = "none";
          win.container.style.boxShadow = "none";
          if (win.pinBtn && win.isPinned) {
            win.pinBtn.style.color = "";
          }
        }

        win.container.style.borderRadius = "0";

        if (win.swapBtn) {
          win.swapBtn.classList.remove("sp-swap-h", "sp-swap-v", "sp-swap-promote", "sp-swap-cycle", "sp-swap-grid");
          if (count === 2) {
            win.swapBtn.classList.add("sp-swap-h");
            win.swapBtn.title = "Swap Sides (S or Drag)";
          } else if (count === 3) {
            if (i === 0) {
              win.swapBtn.classList.add("sp-swap-v");
              win.swapBtn.title = "Swap Side Streams (S or Drag)";
            } else {
              win.swapBtn.classList.add("sp-swap-promote");
              win.swapBtn.title = "Promote to Main Stage (S or Drag)";
            }
          } else {
            win.swapBtn.classList.add("sp-swap-grid");
            win.swapBtn.title = "Move to Slot (S, 1-4, or Drag)";
          }
        }

        let left = 0, top = 0, w = halfW, h = halfH;

        if (count === 2) {
          top = 0;
          h = H;
          if (i === 0) {
            left = 0;
            w = wCol0;
          } else {
            left = wCol0;
            w = wCol1;
          }
        } else if (count === 3) {
          if (i === 0) {
            left = 0;
            top = 0;
            w = wCol0;
            h = H;
          } else if (i === 1) {
            left = wCol0;
            top = 0;
            w = wCol1;
            h = hRow0;
          } else {
            left = wCol0;
            top = hRow0;
            w = wCol1;
            h = hRow1;
          }
        } else {
          const col = i % 2;
          const row = Math.floor(i / 2);
          left = col === 0 ? 0 : wCol0;
          top = row === 0 ? 0 : hRow0;
          w = col === 0 ? wCol0 : wCol1;
          h = row === 0 ? hRow0 : hRow1;
        }

        win.container.style.left = `${left}px`;
        win.container.style.top = `${top}px`;
        win.container.style.width = `${w}px`;
        win.container.style.height = `${h}px`;
      }

      if (pinned.length > 4) {
        this.updatePinnedBorders();
      }

      this.updatePlayTogetherButtons();
    }

    getTopNavOffset() {
      if (this.cachedTopNavOffset !== null) {
        return this.cachedTopNavOffset;
      }
      let topNavOffset = 52;
      const winW = window.innerWidth;
      try {
        const candidates = document.querySelectorAll(
          "[data-a-target='top-nav-container'], #top-nav-container, .top-nav, header"
        );
        for (let i = 0; i < candidates.length; i++) {
          const navRect = candidates[i].getBoundingClientRect();
          if (navRect.height > 20 && navRect.height <= 120 && navRect.width > winW * 0.5 && navRect.top <= 10) {
            topNavOffset = Math.max(topNavOffset, Math.round(navRect.bottom));
            break;
          }
        }
      } catch (_) {}
      this.cachedTopNavOffset = topNavOffset;
      return topNavOffset;
    }

    calculatePosition(targetRect) {
      const margin = 12;
      const previewWidth = Number(this.config.previewWidth) || 480;
      const previewHeight = Math.round(previewWidth * 9 / 16) + 34;
      const winW = window.innerWidth;
      const winH = window.innerHeight;
      const minY = this.getTopNavOffset() + 6;

      const rightVal = (targetRect && typeof targetRect.right === "number") ? targetRect.right : 0;
      const leftVal = (targetRect && typeof targetRect.left === "number") ? targetRect.left : 0;
      const topVal = (targetRect && typeof targetRect.top === "number") ? targetRect.top : 0;
      const heightVal = (targetRect && typeof targetRect.height === "number") ? targetRect.height : 0;

      if (rightVal === 0 && leftVal === 0 && topVal === 0) {
        return { x: 260, y: minY };
      }

      let x;
      const spaceRight = winW - rightVal;
      const spaceLeft = leftVal;

      if (spaceRight >= previewWidth + margin) {
        x = rightVal + margin;
      } else if (spaceLeft >= previewWidth + margin) {
        x = leftVal - previewWidth - margin;
      } else {
        x = spaceRight > spaceLeft ? rightVal - (previewWidth / 2) : leftVal - (previewWidth / 2);
      }

      let y = topVal + (heightVal / 2) - (previewHeight / 2);

      x = Math.max(margin, Math.min(x, winW - previewWidth - margin));
      y = Math.max(minY, Math.min(y, winH - previewHeight - margin));

      return { x: Math.round(x), y: Math.round(y) };
    }

    requestPreview(platform, channel, targetRect, streamTitle = "", onShow = null) {
      if (!this.config[`enabled${platform === "twitch" ? "Twitch" : "Kick"}`]) return false;

      for (const win of this.pinnedWindows) {
        if (win.channel === channel && win.platform === platform) {
          return false;
        }
      }

      this.clearLeaveTimer();

      if (
        this.hoverWindow &&
        this.hoverWindow.channel === channel &&
        this.hoverWindow.platform === platform &&
        this.hoverWindow.container &&
        this.hoverWindow.container.classList.contains("sp-visible")
      ) {
        if (streamTitle && !this.hoverWindow.streamTitle) {
          this.hoverWindow.updateStreamTitle(streamTitle);
        }
        return false;
      }

      if (
        this.enterTimer &&
        this.pendingPreview &&
        this.pendingPreview.platform === platform &&
        this.pendingPreview.channel === channel
      ) {
        this.pendingPreview.targetRect = targetRect;
        if (streamTitle) this.pendingPreview.streamTitle = streamTitle;
        if (onShow) this.pendingPreview.onShow = onShow;
        return true;
      }

      this.pendingPreview = { platform, channel, targetRect, streamTitle, onShow };

      this.clearEnterTimer();
      this.enterTimer = setTimeout(() => {
        const pending = this.pendingPreview;
        this.enterTimer = null;
        this.pendingPreview = null;
        if (!pending) return;
        this.showHoverPreview(pending.platform, pending.channel, pending.targetRect, pending.streamTitle);
        if (typeof pending.onShow === "function") {
          try {
            pending.onShow();
          } catch (_) {}
        }
      }, this.config.hoverDelayMs);

      return true;
    }

    showHoverPreview(platform, channel, targetRect, streamTitle = "") {
      this.clearCleanupTimer();
      const win = this.ensureHoverWindow();
      const { x, y } = this.calculatePosition(targetRect);
      win.show(platform, channel, x, y, undefined, undefined, streamTitle);
      this.updateHoverBorder();
    }

    updateStreamTitle(platform, channel, streamTitle) {
      if (this.pendingPreview && this.pendingPreview.channel === channel && this.pendingPreview.platform === platform) {
        this.pendingPreview.streamTitle = streamTitle;
      }
      if (this.hoverWindow && this.hoverWindow.channel === channel && this.hoverWindow.platform === platform) {
        this.hoverWindow.updateStreamTitle(streamTitle);
      }
      for (const win of this.pinnedWindows) {
        if (win.channel === channel && win.platform === platform) {
          win.updateStreamTitle(streamTitle);
        }
      }
    }

    scheduleHide() {
      this.clearEnterTimer();
      this.clearLeaveTimer();
      this.pendingPreview = null;
      this.leaveTimer = setTimeout(() => {
        this.leaveTimer = null;
        this.hideHoverPreview();
      }, 250);
    }

    hideHoverPreview(immediate = false) {
      this.clearEnterTimer();
      this.clearLeaveTimer();
      this.clearCleanupTimer();
      this.pendingPreview = null;

      if (!this.hoverWindow || !this.hoverWindow.container) return;

      const win = this.hoverWindow;
      win.clearAudioSyncTimers();
      win.clearLoaderFallbackTimer();
      win.container.classList.remove("sp-visible");
      win.channel = null;
      win.platform = null;
      win.showStartTime = 0;
      win.lastReportedLoadTime = null;

      const cleanup = () => {
        this.cleanupTimer = null;
        if (win && win.iframe && (!win.container || !win.container.classList.contains("sp-visible"))) {
          win.hasUserAdjustedAudio = false;
          const curSrc = win.iframe.getAttribute("src") || "";
          if (!win.usingFallbackEmbed && win.fastPlayerReady && EXTENSION_PLAYER_URL && curSrc.startsWith(EXTENSION_PLAYER_URL) && win.iframe.contentWindow) {
            try {
              win.iframe.contentWindow.postMessage({ type: "PREVIEW_STOP" }, EXTENSION_ORIGIN);
            } catch (_) {
              win.fastPlayerReady = false;
              win.iframe.src = "about:blank";
            }
          } else if (curSrc !== "about:blank") {
            win.usingFallbackEmbed = false;
            win.fastPlayerReady = false;
            win.iframe.src = "about:blank";
          }
          if (win.loader) win.loader.classList.remove("sp-loaded");
        }
      };

      if (immediate) {
        cleanup();
      } else {
        this.cleanupTimer = setTimeout(cleanup, 200);
      }
    }

    clearEnterTimer() {
      if (this.enterTimer) {
        clearTimeout(this.enterTimer);
        this.enterTimer = null;
      }
    }

    clearLeaveTimer() {
      if (this.leaveTimer) {
        clearTimeout(this.leaveTimer);
        this.leaveTimer = null;
      }
    }

    clearCleanupTimer() {
      if (this.cleanupTimer) {
        clearTimeout(this.cleanupTimer);
        this.cleanupTimer = null;
      }
    }
  }

  window.StreamPreviewCore = new StreamPreviewCore();
})();
