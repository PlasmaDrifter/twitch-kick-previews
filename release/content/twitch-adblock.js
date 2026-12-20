(() => {
  'use strict';

  if (window.__TWITCH_HYBRID_ADBLOCK_ACTIVE__) {
    return;
  }
  window.__TWITCH_HYBRID_ADBLOCK_ACTIVE__ = true;

  function getChannelFromLocation() {
    try {
      const params = new URLSearchParams(window.location.search || '');
      const qChannel = (params.get('channel') || '').trim().toLowerCase();
      if (qChannel && /^[a-z0-9_]{1,25}$/.test(qChannel)) {
        return qChannel;
      }
      const parts = String(window.location.pathname || '')
        .split('/')
        .filter(Boolean);
      if (parts.length === 0) return '';
      let candidate = parts[0].toLowerCase();
      if (candidate === 'popout' && parts[1]) {
        candidate = parts[1].toLowerCase();
      }
      if (/^[a-z0-9_]{1,25}$/.test(candidate)) {
        return candidate;
      }
      return '';
    } catch {
      return '';
    }
  }

  const TAB_ID =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2) + Date.now().toString(36);

  const currentScript = document.currentScript;
  const initialPreferLowRes = Boolean(
    currentScript && currentScript.dataset && currentScript.dataset.preferLowRes === 'true'
  );

  const CONFIG = {
    TAB_ID,
    STRICT_MODE: false,
    FORCE_H264_COMPAT: false,
    DEBUG_MODE: false,
    PREFER_LOW_RES: initialPreferLowRes,
    LAST_WINNING_PROFILE: '',
    BACKUP_PROFILES: [
      { tag: 'web-frontpage', clientId: 'kimne78kx3ncx6brgo4mv6wki5h1ko', platform: 'web', playerType: 'frontpage', allowSource: true, useBgFetch: true },
      { tag: 'web-mobile', clientId: 'kimne78kx3ncx6brgo4mv6wki5h1ko', platform: 'web', playerType: 'mobile_web', allowSource: true, useBgFetch: true },
      { tag: 'web-channel-home', clientId: 'kimne78kx3ncx6brgo4mv6wki5h1ko', platform: 'web', playerType: 'channel_home_live', allowSource: true, useBgFetch: true },
      { tag: 'ps4', clientId: 'kimne78kx3ncx6brgo4mv6wki5h1ko', platform: 'ps4', playerType: 'site', allowSource: true, useBgFetch: true },
      { tag: 'android-mobile-feed', clientId: 'kd1unb4b3q4t58fwlpcbzcbnm76a8fp', platform: 'android', playerType: 'mobile_feed', allowSource: true, useBgFetch: true },
      { tag: 'web-thunderdome', clientId: 'kimne78kx3ncx6brgo4mv6wki5h1ko', platform: 'web', playerType: 'thunderdome', allowSource: true, useBgFetch: true },
      { tag: 'web-popout', clientId: 'kimne78kx3ncx6brgo4mv6wki5h1ko', platform: 'web', playerType: 'popout', allowSource: true, useBgFetch: true },
      { tag: 'web-pbp-anon', clientId: 'kimne78kx3ncx6brgo4mv6wki5h1ko', platform: 'web', playerType: 'picture-by-picture', allowSource: true, useBgFetch: true },
      { tag: 'web-autoplay', clientId: 'kimne78kx3ncx6brgo4mv6wki5h1ko', platform: 'web', playerType: 'autoplay', allowSource: false, useBgFetch: true },
      { tag: 'web-pbp-auth', clientId: 'kimne78kx3ncx6brgo4mv6wki5h1ko', platform: 'web', playerType: 'picture-by-picture', allowSource: true, useBgFetch: false, omitCredentials: false },
      { tag: 'web-embed-anon', clientId: 'kimne78kx3ncx6brgo4mv6wki5h1ko', platform: 'web', playerType: 'embed', allowSource: true, useBgFetch: true },
      { tag: 'tv-client', clientId: 'ue6666qo983tsx6so1t0vnawi233wa', platform: 'web', playerType: 'embed', allowSource: false, useBgFetch: true }
    ],
    TWITCH_CLIENT_ID: 'kimne78kx3ncx6brgo4mv6wki5h1ko',
    INITIAL_CHANNEL: getChannelFromLocation()
  };

  let mainBridge = null;
  if (typeof BroadcastChannel === 'function') {
    try {
      mainBridge = new BroadcastChannel(`sp-adblock-bg-${TAB_ID}`);
      mainBridge.onmessage = (event) => {
        const req = event && event.data;
        if (!req || typeof req !== 'object') return;
        if (req.type === 'bg-req' && req.id && req.url) {
          window.postMessage({
            type: 'SP_ADBLOCK_BG_REQ',
            scope: TAB_ID,
            id: req.id,
            url: req.url,
            method: req.method || 'GET',
            headers: req.headers || {},
            body: req.body || null,
            timeout: req.timeout || 2600
          }, '*');
        } else if (req.type === 'bg-abort' && req.id) {
          window.postMessage({
            type: 'SP_ADBLOCK_BG_ABORT',
            id: req.id
          }, '*');
        } else if (req.type === 'bg-winning-profile' && req.profile) {
          CONFIG.LAST_WINNING_PROFILE = req.profile;
          window.postMessage({
            type: 'SP_ADBLOCK_WINNING_PROFILE',
            profile: req.profile
          }, '*');
        }
      };
    } catch {
      mainBridge = null;
    }
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'SP_ADBLOCK_BG_RES' && data.id && mainBridge) {
      try {
        mainBridge.postMessage({
          type: 'bg-res',
          id: data.id,
          ok: Boolean(data.ok),
          status: data.status || 0,
          text: data.text || '',
          error: data.error
        });
      } catch {
        // ignore
      }
    } else if (data.type === 'SP_ADBLOCK_PREFERRED_PROFILE' && data.profile) {
      CONFIG.LAST_WINNING_PROFILE = data.profile;
      if (mainBridge) {
        try {
          mainBridge.postMessage({ type: 'bg-preferred-profile', profile: data.profile });
        } catch {
          // ignore
        }
      }
    } else if (data.type === 'SP_ADBLOCK_CONFIG' && typeof data.preferLowRes === 'boolean') {
      CONFIG.PREFER_LOW_RES = data.preferLowRes;
      if (mainBridge) {
        try {
          mainBridge.postMessage({ type: 'bg-config', preferLowRes: data.preferLowRes });
        } catch {
          // ignore
        }
      }
    }
  });

  window.postMessage({ type: 'SP_ADBLOCK_READY', scope: TAB_ID }, '*');

  function injectAdPopupHiderStyles() {
    if (document.getElementById('sp-tw-adblock-styles')) return;
    const host = document.head || document.documentElement;
    if (!host) return;
    const style = document.createElement('style');
    style.id = 'sp-tw-adblock-styles';
    style.textContent = `
      [data-test-selector="stream-display-ad"],
      .stream-display-ad__container,
      [data-a-target="video-ad-label"],
      [data-a-target="video-ad-countdown"],
      [data-a-target="player-overlay-ad-banner"],
      .ad-banner,
      [data-test-selector="ad-banner-default-text"],
      [data-a-target*="ad-notice"],
      [data-test-selector*="ad-notice"],
      [data-a-target*="learn-more"],
      [data-test-selector*="learn-more"] {
        display: none !important;
      }
    `;
    host.appendChild(style);
  }

  if (document.head || document.documentElement) {
    injectAdPopupHiderStyles();
  } else {
    document.addEventListener('DOMContentLoaded', injectAdPopupHiderStyles, { once: true });
  }

  function installFetchHook(cfg, scopeLabel, targetGlobal) {
    const g = targetGlobal || self;
    if (typeof g === 'undefined' || typeof g.fetch !== 'function') {
      return;
    }
    if (g.__TWITCH_FETCH_HOOKED__) {
      return;
    }
    g.__TWITCH_FETCH_HOOKED__ = true;

    const originalFetch = g.fetch.bind(g);
    const USHER_CHANNEL_REGEX =
      /^https?:\/\/usher\.ttvnw\.net\/api\/(?:v\d+\/)?channel\/hls\/([^/?#.]+)(?:\.m3u8)?/i;
    const USHER_HOST_REGEX = /^https?:\/\/usher\.ttvnw\.net\//i;
    const EDGE_ADS_REGEX = /^https?:\/\/edge\.ads\.twitch\.tv\//i;
    const MEDIA_PLAYLIST_REGEX = /^https?:\/\/[^/]*\.ttvnw\.net\/(.*\.m3u8|v1\/playlist\/)/i;
    const SEGMENT_REGEX = /\.(ts|m4s|mp4)(\?|$)/i;
    const VOD_REGEX = /\/vod\//i;
    const AD_DATERANGE_REGEX =
      /(CLASS="twitch-stitched-ad"|ID="stitched-ad|twitch-ad-quartile|X-TV-TWITCH-AD|SCTE35-OUT)/i;
    const GQL_URL = 'https://gql.twitch.tv/gql';
    const GQL_QUERY =
      'query PlaybackAccessToken_Template($login: String!, $isLive: Boolean!, $vodID: ID!, $isVod: Boolean!, $playerType: String!, $platform: String!) {' +
      '  streamPlaybackAccessToken(channelName: $login, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isLive) {' +
      '    value signature __typename' +
      '  }' +
      '  videoPlaybackAccessToken(id: $vodID, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isVod) {' +
      '    value signature __typename' +
      '  }' +
      '}';

    if (typeof g.XMLHttpRequest === 'function') {
      const origXhrOpen = g.XMLHttpRequest.prototype.open;
      const origXhrSend = g.XMLHttpRequest.prototype.send;
      g.XMLHttpRequest.prototype.open = function patchedXhrOpen(method, url, ...rest) {
        this.__twBlockEdgeAds = EDGE_ADS_REGEX.test(String(url || ''));
        return origXhrOpen.call(this, method, url, ...rest);
      };
      g.XMLHttpRequest.prototype.send = function patchedXhrSend(body) {
        if (this.__twBlockEdgeAds) {
          try {
            Object.defineProperty(this, 'readyState', { value: 4, configurable: true });
            Object.defineProperty(this, 'status', { value: 200, configurable: true });
            Object.defineProperty(this, 'responseText', { value: '', configurable: true });
            Object.defineProperty(this, 'response', { value: '', configurable: true });
          } catch {
            // ignore
          }
          queueMicrotask(() => {
            if (typeof this.onreadystatechange === 'function') this.onreadystatechange();
            if (typeof this.onload === 'function') this.onload();
            this.dispatchEvent(new Event('load'));
            this.dispatchEvent(new Event('loadend'));
          });
          return;
        }
        return origXhrSend.call(this, body);
      };
    }

    let currentChannel = String(cfg.INITIAL_CHANNEL || '').toLowerCase();
    let channelOpenedAt = Date.now();
    let adActive = false;
    let wasServingBackup = false;
    let discontinuityAnchorUrl = '';
    let discontinuitySeqOffset = 0;
    let lastEmittedMediaSeq = -1;
    let mediaSeqOffset = 0;
    let backupSession = null;
    let warmBackupSessions = [];
    let backupCooldownUntil = 0;
    let activeWaterfallController = null;
    let activeWaterfallPromise = null;
    let activeWaterfallChannel = '';
    const playlistCodecMap = new Map();
    const playlistResolutionMap = new Map();
    const failedBackupProfiles = new Set();
    const cleanSegmentMap = new Map();
    const blockedAdSegmentUrls = new Map();
    let activeVideoCodec = '';
    let highResVideoCodec = '';
    let activeStreamHeight = 0;
    let maxMasterHeight = 0;
    let channelHas2kVariant = false;
    let lastActiveBackupProfile = '';
    let lastSupportedCodecs = 'av1,h265,h264';
    let cleanPlaylistStreak = 0;
    let lastAdDetectedAt = 0;
    let sessionForceH264 = false;
    let preferredProfileKey = cfg.LAST_WINNING_PROFILE || '';

    function logDebug(level, message, details) {
      if (!cfg.DEBUG_MODE) return;
      const prefix = `[StreamPreviews][Adblock][${scopeLabel}]`;
      const logger = typeof console[level] === 'function' ? console[level] : console.log;
      if (details !== undefined) {
        logger(prefix, message, details);
      } else {
        logger(prefix, message);
      }
    }

    function resetChannelState(nextChannel) {
      if (!nextChannel || currentChannel === nextChannel) return;
      if (activeWaterfallController) {
        try {
          activeWaterfallController.abort();
        } catch {
          // ignore
        }
        activeWaterfallController = null;
      }
      activeWaterfallPromise = null;
      activeWaterfallChannel = '';
      currentChannel = nextChannel;
      channelOpenedAt = Date.now();
      adActive = false;
      wasServingBackup = false;
      discontinuityAnchorUrl = '';
      discontinuitySeqOffset = 0;
      lastEmittedMediaSeq = -1;
      mediaSeqOffset = 0;
      backupSession = null;
      warmBackupSessions = [];
      backupCooldownUntil = 0;
      playlistCodecMap.clear();
      playlistResolutionMap.clear();
      failedBackupProfiles.clear();
      cleanSegmentMap.clear();
      blockedAdSegmentUrls.clear();
      activeVideoCodec = '';
      highResVideoCodec = '';
      activeStreamHeight = 0;
      maxMasterHeight = 0;
      channelHas2kVariant = false;
      lastActiveBackupProfile = '';
      lastSupportedCodecs = 'av1,h265,h264';
      cleanPlaylistStreak = 0;
      lastAdDetectedAt = 0;
    }

    function generateDeviceId() {
      const chars = '0123456789abcdefghijklmnopqrstuvwxyz';
      let id = '';
      for (let i = 0; i < 32; i += 1) {
        id += chars[Math.floor(Math.random() * chars.length)];
      }
      return id;
    }

    function createSilentBlackTsSegment() {
      const ts = new Uint8Array(188 * 3);
      ts.fill(0xff);
      const pat = [
        0x47, 0x40, 0x00, 0x10, 0x00,
        0x00, 0xb0, 0x0d, 0x00, 0x01, 0xc1, 0x00, 0x00,
        0x00, 0x01, 0xf0, 0x00,
        0x2a, 0xb1, 0x04, 0xb2
      ];
      ts.set(pat, 0);
      const pmt = [
        0x47, 0x50, 0x00, 0x10, 0x00,
        0x02, 0xb0, 0x12, 0x00, 0x01, 0xc1, 0x00, 0x00,
        0xe1, 0x00, 0xf0, 0x00,
        0x1b, 0xe1, 0x00, 0xf0, 0x00,
        0x2e, 0x70, 0x19, 0x05
      ];
      ts.set(pmt, 188);
      const videoPes = [
        0x47, 0x41, 0x00, 0x30,
        0x07, 0x10, 0x00, 0x00, 0x00, 0x00, 0x7e, 0x00,
        0x00, 0x00, 0x01, 0xe0, 0x00, 0x00, 0x80, 0x80, 0x05,
        0x21, 0x00, 0x01, 0x00, 0x01,
        0x00, 0x00, 0x00, 0x01, 0x09, 0xf0,
        0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0xc0, 0x0d, 0xd9, 0x01, 0x41, 0xfa, 0x10,
        0x00, 0x00, 0x03, 0x00, 0x10, 0x00, 0x00, 0x03, 0x03, 0xc0, 0xf1, 0x42, 0x99, 0x60,
        0x00, 0x00, 0x00, 0x01, 0x68, 0xce, 0x3c, 0x80,
        0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84, 0x21, 0xa0
      ];
      ts.set(videoPes, 376);
      return ts;
    }

    const SILENT_BLACK_TS = createSilentBlackTsSegment();

    function extractRequestUrl(input) {
      if (typeof input === 'string') return input;
      if (input && typeof input.url === 'string') return input.url;
      return String(input || '');
    }

    function hasAdMarkers(playlistText) {
      if (!playlistText) return false;
      const lines = playlistText.split(/\r?\n/);
      let inAdBlock = false;
      let seenAdSeg = false;
      for (let i = 0; i < lines.length; i += 1) {
        const trimmed = lines[i].trim();
        if (!trimmed) continue;
        if (trimmed.startsWith('#EXT-X-DATERANGE:')) {
          if (AD_DATERANGE_REGEX.test(trimmed)) {
            inAdBlock = true;
            seenAdSeg = false;
          }
          continue;
        }
        if (trimmed.startsWith('#EXT-X-DISCONTINUITY')) {
          if (inAdBlock && seenAdSeg) {
            inAdBlock = false;
            seenAdSeg = false;
          }
          continue;
        }
        if (trimmed.startsWith('#EXTINF:')) {
          if (inAdBlock || /(stitched-ad|twitch-stitched-ad|Amazon)/i.test(trimmed)) {
            seenAdSeg = true;
            return true;
          }
        }
      }
      return false;
    }

    let bgBridgeChannel = null;
    const pendingBgRequests = new Map();
    let bgReqSeq = 0;
    const tabId = cfg.TAB_ID || 'default';

    if (typeof BroadcastChannel === 'function') {
      try {
        bgBridgeChannel = new BroadcastChannel(`sp-adblock-bg-${tabId}`);
        bgBridgeChannel.onmessage = (event) => {
          const msg = event && event.data;
          if (!msg || typeof msg !== 'object') return;
          if (msg.type === 'bg-preferred-profile' && msg.profile) {
            preferredProfileKey = msg.profile;
            return;
          }
          if (msg.type === 'bg-config' && typeof msg.preferLowRes === 'boolean') {
            cfg.PREFER_LOW_RES = msg.preferLowRes;
            return;
          }
          if (msg.type !== 'bg-res' || !msg.id) return;
          const pending = pendingBgRequests.get(msg.id);
          if (!pending) return;
          pendingBgRequests.delete(msg.id);
          clearTimeout(pending.timer);
          if (pending.signal && pending.onAbort) {
            pending.signal.removeEventListener('abort', pending.onAbort);
          }
          if (msg.error && !msg.status) {
            pending.reject(new Error(msg.error));
            return;
          }
          pending.resolve({
            ok: Boolean(msg.ok),
            status: msg.status || 0,
            text: async () => msg.text || '',
            json: async () => JSON.parse(msg.text || '{}')
          });
        };
      } catch {
        bgBridgeChannel = null;
      }
    }

    function bgFetch(url, options = {}) {
      const signal = options.signal;
      if (!bgBridgeChannel) {
        return originalFetch(url, {
          method: options.method || 'GET',
          headers: options.headers,
          body: options.body,
          credentials: 'omit',
          cache: 'no-store',
          signal
        });
      }

      return new Promise((resolve, reject) => {
        if (signal && signal.aborted) {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
          return;
        }

        bgReqSeq += 1;
        const id = `${scopeLabel}-${Date.now()}-${bgReqSeq}`;
        const timeoutMs = options.timeout || 2600;

        const cleanup = () => {
          pendingBgRequests.delete(id);
          clearTimeout(timer);
          if (signal) {
            signal.removeEventListener('abort', onAbort);
          }
        };

        const sendBgAbort = () => {
          try {
            bgBridgeChannel.postMessage({ type: 'bg-abort', id });
          } catch {
            // ignore
          }
        };

        const onAbort = () => {
          cleanup();
          sendBgAbort();
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        };

        const timer = setTimeout(() => {
          cleanup();
          sendBgAbort();
          const err = new Error('Timeout');
          err.name = 'AbortError';
          reject(err);
        }, timeoutMs);

        if (signal) {
          signal.addEventListener('abort', onAbort, { once: true });
        }

        pendingBgRequests.set(id, { resolve, reject, timer, signal, onAbort });

        try {
          bgBridgeChannel.postMessage({
            type: 'bg-req',
            id,
            url,
            method: options.method || 'GET',
            headers: options.headers || {},
            body: options.body || null,
            timeout: timeoutMs
          });
        } catch {
          cleanup();
          originalFetch(url, {
            method: options.method || 'GET',
            headers: options.headers,
            body: options.body,
            credentials: 'omit',
            cache: 'no-store',
            signal
          }).then(resolve, reject);
        }
      });
    }

    function profileFetch(url, options, useBgFetch = true, omitCredentials = true) {
      if (useBgFetch !== false) {
        return bgFetch(url, Object.assign({ timeout: 2600 }, options));
      }
      const fetchInit = {
        method: options.method || 'GET',
        headers: options.headers,
        body: options.body,
        cache: 'no-store',
        signal: options.signal
      };
      if (omitCredentials) {
        fetchInit.credentials = 'omit';
      }
      return originalFetch(url, fetchInit);
    }

    async function fetchAnonymousToken(channel, clientId, playerType, platform, signal, useBgFetch = true, omitCredentials = true) {
      const deviceId = generateDeviceId();
      const res = await profileFetch(
        GQL_URL,
        {
          method: 'POST',
          signal,
          headers: {
            'Client-ID': clientId || cfg.TWITCH_CLIENT_ID || 'kimne78kx3ncx6brgo4mv6wki5h1ko',
            'Device-ID': deviceId,
            'X-Device-Id': deviceId,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            operationName: 'PlaybackAccessToken_Template',
            query: GQL_QUERY,
            variables: {
              isLive: true,
              login: channel,
              isVod: false,
              vodID: '',
              playerType,
              platform: platform || 'web'
            }
          })
        },
        useBgFetch,
        omitCredentials
      );

      if (!res.ok) {
        throw new Error(`GQL HTTP ${res.status}`);
      }
      const json = await res.json();
      const token = json && json.data && json.data.streamPlaybackAccessToken;
      if (!token || !token.value || !token.signature) {
        throw new Error('No token');
      }
      return token;
    }

    function detectVideoCodecFamily(infLine) {
      const match = infLine.match(/CODECS="([^"]+)"/i);
      if (!match) return '';
      const codecs = match[1].toLowerCase();
      if (codecs.includes('avc1')) return 'h264';
      if (codecs.includes('hvc1') || codecs.includes('hev1')) return 'hevc';
      if (codecs.includes('av01')) return 'av1';
      return '';
    }

    function normalizeMediaUrlKey(rawUrl) {
      try {
        const parsed = new URL(rawUrl);
        return `${parsed.origin}${parsed.pathname}`;
      } catch {
        return rawUrl;
      }
    }

    function recordMasterPlaylistCodecs(masterText) {
      if (!masterText || !masterText.includes('#EXT-X-STREAM-INF:')) return;
      const lines = masterText.split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i].trim();
        if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
        const codec = detectVideoCodecFamily(line);
        const resMatch = line.match(/RESOLUTION=\d+x(\d+)/i);
        const height = resMatch ? Number.parseInt(resMatch[1], 10) : 0;
        const nextUrl = (lines[i + 1] || '').trim();
        if (!nextUrl || nextUrl.startsWith('#')) continue;
        const normKey = normalizeMediaUrlKey(nextUrl);
        if (codec) {
          playlistCodecMap.set(nextUrl, codec);
          playlistCodecMap.set(normKey, codec);
        }
        if (height > 0) {
          playlistResolutionMap.set(nextUrl, height);
          playlistResolutionMap.set(normKey, height);
          if (height > maxMasterHeight) {
            maxMasterHeight = height;
          }
          if (height >= 1440) {
            channelHas2kVariant = true;
            if (codec) {
              highResVideoCodec = codec;
            }
          }
        }
      }
    }

    function selectCandidateVariantsFromMaster(masterText, requiredCodec, currentHeight, has2k) {
      const lines = masterText.split(/\r?\n/);
      const variants = [];
      const is2kStream = (currentHeight >= 1440 || Boolean(has2k)) && !cfg.FORCE_H264_COMPAT;

      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i].trim();
        if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;

        const nextUrl = (lines[i + 1] || '').trim();
        if (!nextUrl || nextUrl.startsWith('#')) continue;
        if (/VIDEO="audio_only"/i.test(line)) continue;

        const codec = detectVideoCodecFamily(line);
        if (requiredCodec && ((codec && codec !== requiredCodec) || (is2kStream && !codec))) {
          continue;
        }

        const bwMatch = line.match(/BANDWIDTH=(\d+)/i);
        const resMatch = line.match(/RESOLUTION=(\d+)x(\d+)/i);
        const bandwidth = bwMatch ? Number.parseInt(bwMatch[1], 10) : 0;
        const height = resMatch ? Number.parseInt(resMatch[2], 10) : 0;

        if (is2kStream && (height < 1440 || codec === 'h264')) {
          continue;
        }

        variants.push({
          url: nextUrl,
          bandwidth,
          height,
          codec,
          label: height ? `${height}p` : 'Backup'
        });
      }

      if (variants.length === 0) return [];

      const hdOrSdVariants = variants.filter((v) => v.height === 0 || v.height >= 360);
      const pool = hdOrSdVariants.length > 0 ? hdOrSdVariants : variants;

      if (cfg.PREFER_LOW_RES && !is2kStream) {
        const lowResPool = pool
          .filter((v) => v.height > 0 && v.height <= 480)
          .sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);
        const higherPool = pool
          .filter((v) => v.height > 480)
          .sort((a, b) => a.height - b.height || a.bandwidth - b.bandwidth);
        const candidates = [];
        if (lowResPool.length > 0) {
          candidates.push(lowResPool[0]);
        }
        if (higherPool.length > 0 && !candidates.some((c) => c.url === higherPool[0].url)) {
          candidates.push(higherPool[0]);
        } else if (lowResPool.length > 1) {
          candidates.push(lowResPool[1]);
        }
        if (candidates.length === 0) {
          candidates.push(pool[pool.length - 1]);
        }
        return candidates.slice(0, 2);
      }

      pool.sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);

      const candidates = [pool[0]];
      const mid480 = pool.find((v) => v.height > 0 && v.height <= 480);
      if (mid480 && !candidates.some((c) => c.url === mid480.url)) {
        candidates.push(mid480);
      } else {
        const lowest = pool[pool.length - 1];
        if (lowest && !candidates.some((c) => c.url === lowest.url)) {
          candidates.push(lowest);
        }
      }

      return candidates.slice(0, 2);
    }

    function extractFirstSegmentUrl(m3u8Text) {
      const lines = m3u8Text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        if (!lines[i].trim().startsWith('#EXTINF:')) continue;
        for (let j = i + 1; j < lines.length; j += 1) {
          const candidate = lines[j].trim();
          if (!candidate || candidate.startsWith('#')) continue;
          return candidate;
        }
      }
      return '';
    }

    function applyHlsContinuity(m3u8Text, isTransition) {
      if (isTransition) {
        const nextAnchor = extractFirstSegmentUrl(m3u8Text);
        if (nextAnchor) {
          discontinuityAnchorUrl = nextAnchor;
        }
      }

      const lines = m3u8Text.split(/\r?\n/);
      let mediaSeqIdx = -1;
      let targetDurationIdx = -1;
      let discSeqIdx = -1;

      for (let i = 0; i < lines.length; i += 1) {
        const trimmed = lines[i].trim();
        if (trimmed.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
          mediaSeqIdx = i;
          const rawSeq = Number.parseInt(trimmed.slice('#EXT-X-MEDIA-SEQUENCE:'.length), 10);
          if (Number.isFinite(rawSeq)) {
            let adjustedSeq = rawSeq + mediaSeqOffset;
            if (lastEmittedMediaSeq >= 0 && adjustedSeq < lastEmittedMediaSeq) {
              mediaSeqOffset += lastEmittedMediaSeq - adjustedSeq;
              adjustedSeq = lastEmittedMediaSeq;
            }
            lastEmittedMediaSeq = adjustedSeq;
            lines[i] = `#EXT-X-MEDIA-SEQUENCE:${adjustedSeq}`;
          }
        } else if (trimmed.startsWith('#EXT-X-TARGETDURATION:')) {
          targetDurationIdx = i;
        } else if (trimmed.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE:')) {
          discSeqIdx = i;
        }
      }

      if (discontinuityAnchorUrl) {
        let anchorIndex = -1;
        for (let i = 0; i < lines.length; i += 1) {
          if (lines[i].trim() === discontinuityAnchorUrl) {
            anchorIndex = i;
            break;
          }
        }

        if (anchorIndex >= 0) {
          let insertIdx = anchorIndex;
          while (insertIdx > 0) {
            const prevTrimmed = lines[insertIdx - 1].trim();
            if (
              prevTrimmed.startsWith('#EXTINF:') ||
              prevTrimmed.startsWith('#EXT-X-PROGRAM-DATE-TIME:') ||
              prevTrimmed.startsWith('#EXT-X-BYTERANGE:')
            ) {
              insertIdx -= 1;
            } else {
              break;
            }
          }
          const beforeTag = insertIdx > 0 ? lines[insertIdx - 1].trim() : '';
          if (beforeTag !== '#EXT-X-DISCONTINUITY') {
            lines.splice(insertIdx, 0, '#EXT-X-DISCONTINUITY');
            if (mediaSeqIdx >= insertIdx) mediaSeqIdx += 1;
            if (targetDurationIdx >= insertIdx) targetDurationIdx += 1;
            if (discSeqIdx >= insertIdx) discSeqIdx += 1;
          }
        } else {
          discontinuityAnchorUrl = '';
          discontinuitySeqOffset += 1;
        }
      }

      if (discontinuitySeqOffset > 0) {
        if (discSeqIdx >= 0) {
          const rawDisc = Number.parseInt(
            lines[discSeqIdx].trim().slice('#EXT-X-DISCONTINUITY-SEQUENCE:'.length),
            10
          );
          const nextDisc = (Number.isFinite(rawDisc) ? rawDisc : 0) + discontinuitySeqOffset;
          lines[discSeqIdx] = `#EXT-X-DISCONTINUITY-SEQUENCE:${nextDisc}`;
        } else {
          const anchorHeaderIdx = mediaSeqIdx >= 0 ? mediaSeqIdx : targetDurationIdx;
          if (anchorHeaderIdx >= 0) {
            lines.splice(anchorHeaderIdx + 1, 0, `#EXT-X-DISCONTINUITY-SEQUENCE:${discontinuitySeqOffset}`);
          }
        }
      }

      return lines.join('\n');
    }

    function createPlaylistResponse(m3u8Text, status = 200, statusText = 'OK') {
      return new Response(m3u8Text, {
        status,
        statusText,
        headers: { 'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8' }
      });
    }

    function collectCleanSegmentsFromPlaylist(m3u8Text) {
      if (!m3u8Text || !m3u8Text.includes('#EXTINF:')) return;
      const lines = m3u8Text.split(/\r?\n/);
      const now = Date.now();
      const expiresAt = now + 60_000;

      if (cleanSegmentMap.size > 120) {
        for (const [k, v] of cleanSegmentMap.entries()) {
          if (v.expiresAt <= now) cleanSegmentMap.delete(k);
        }
      }

      let inAdBlock = false;
      let seenAdSeg = false;
      let pendingPdt = '';
      let pendingLiveSeq = '';
      let pendingIsAd = false;

      for (let i = 0; i < lines.length; i += 1) {
        const trimmed = lines[i].trim();
        if (!trimmed) continue;

        if (trimmed.startsWith('#EXT-X-DATERANGE:')) {
          if (AD_DATERANGE_REGEX.test(trimmed)) {
            inAdBlock = true;
            seenAdSeg = false;
          }
          continue;
        }
        if (trimmed.startsWith('#EXT-X-DISCONTINUITY')) {
          if (inAdBlock && seenAdSeg) {
            inAdBlock = false;
            seenAdSeg = false;
          }
          continue;
        }
        if (trimmed.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) {
          pendingPdt = trimmed.slice('#EXT-X-PROGRAM-DATE-TIME:'.length).trim();
          continue;
        }
        if (trimmed.startsWith('#EXT-X-TWITCH-LIVE-SEQUENCE:')) {
          pendingLiveSeq = trimmed.slice('#EXT-X-TWITCH-LIVE-SEQUENCE:'.length).trim();
          continue;
        }
        if (trimmed.startsWith('#EXTINF:')) {
          pendingIsAd = inAdBlock || /(stitched-ad|twitch-stitched-ad|Amazon)/i.test(trimmed);
          if (pendingIsAd) {
            seenAdSeg = true;
          }
          continue;
        }
        if (!trimmed.startsWith('#')) {
          if (!pendingIsAd && (pendingLiveSeq || pendingPdt)) {
            if (pendingLiveSeq) {
              cleanSegmentMap.set(`seq:${pendingLiveSeq}`, { url: trimmed, expiresAt });
            }
            if (pendingPdt) {
              cleanSegmentMap.set(`pdt:${pendingPdt}`, { url: trimmed, expiresAt });
            }
          }
          pendingPdt = '';
          pendingLiveSeq = '';
          pendingIsAd = false;
        }
      }
    }

    function swapAdSegmentsInPlaylist(m3u8Text, stripUnreplaced = false, playlistUrl = '') {
      const lines = m3u8Text.split(/\r?\n/);
      const now = Date.now();
      let inAdBlock = false;
      let seenAdSeg = false;
      let pendingPdt = '';
      let pendingLiveSeq = '';
      let pendingIsAd = false;
      let swappedCount = 0;
      const remainingAdUrls = [];

      for (let i = 0; i < lines.length; i += 1) {
        const trimmed = lines[i].trim();
        if (!trimmed) continue;

        if (trimmed.startsWith('#EXT-X-DATERANGE:')) {
          if (AD_DATERANGE_REGEX.test(trimmed)) {
            inAdBlock = true;
            seenAdSeg = false;
          }
          continue;
        }
        if (trimmed.startsWith('#EXT-X-DISCONTINUITY')) {
          if (inAdBlock && seenAdSeg) {
            inAdBlock = false;
            seenAdSeg = false;
          }
          continue;
        }
        if (trimmed.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) {
          pendingPdt = trimmed.slice('#EXT-X-PROGRAM-DATE-TIME:'.length).trim();
          continue;
        }
        if (trimmed.startsWith('#EXT-X-TWITCH-LIVE-SEQUENCE:')) {
          pendingLiveSeq = trimmed.slice('#EXT-X-TWITCH-LIVE-SEQUENCE:'.length).trim();
          continue;
        }
        if (trimmed.startsWith('#EXTINF:')) {
          pendingIsAd = inAdBlock || /(stitched-ad|twitch-stitched-ad|Amazon)/i.test(trimmed);
          if (pendingIsAd) {
            seenAdSeg = true;
          }
          continue;
        }
        if (!trimmed.startsWith('#')) {
          if (pendingIsAd) {
            const seqHit = pendingLiveSeq ? cleanSegmentMap.get(`seq:${pendingLiveSeq}`) : null;
            const pdtHit = pendingPdt ? cleanSegmentMap.get(`pdt:${pendingPdt}`) : null;
            const replacement =
              (seqHit && seqHit.expiresAt > now && seqHit.url) ||
              (pdtHit && pdtHit.expiresAt > now && pdtHit.url) ||
              '';
            if (replacement) {
              lines[i] = replacement;
              swappedCount += 1;
            } else {
              remainingAdUrls.push(trimmed);
            }
          }
          pendingPdt = '';
          pendingLiveSeq = '';
          pendingIsAd = false;
        }
      }

      if (stripUnreplaced && remainingAdUrls.length > 0) {
        const unreplacedSet = new Set(remainingAdUrls);
        const strippedLines = [];
        let stripInAdBlock = false;
        let stripSeenAdSeg = false;
        let pendingSegIsAd = false;
        let pendingMeta = [];
        let strippedCount = 0;
        let keptRegularSegments = 0;
        let lastDroppedAdBlock = null;
        let lastDroppedAdUrl = '';
        let needsDiscontinuityAfterStrip = false;

        for (let i = 0; i < lines.length; i += 1) {
          const rawLine = lines[i];
          const trimmed = rawLine.trim();

          if (trimmed.startsWith('#EXT-X-DATERANGE:')) {
            if (AD_DATERANGE_REGEX.test(trimmed)) {
              stripInAdBlock = true;
              stripSeenAdSeg = false;
              continue;
            }
            strippedLines.push(rawLine);
            continue;
          }

          if (trimmed.startsWith('#EXT-X-DISCONTINUITY')) {
            if (stripInAdBlock) {
              if (stripSeenAdSeg) {
                stripInAdBlock = false;
                stripSeenAdSeg = false;
              }
              continue;
            }
            strippedLines.push(rawLine);
            continue;
          }

          if (trimmed.startsWith('#EXT-X-PROGRAM-DATE-TIME:') || trimmed.startsWith('#EXT-X-TWITCH-LIVE-SEQUENCE:')) {
            pendingMeta.push(rawLine);
            continue;
          }

          if (trimmed.startsWith('#EXTINF:')) {
            pendingSegIsAd = stripInAdBlock || /(stitched-ad|twitch-stitched-ad|Amazon)/i.test(trimmed);
            if (pendingSegIsAd) {
              stripSeenAdSeg = true;
            }
            pendingMeta.push(rawLine);
            continue;
          }

          if (trimmed && !trimmed.startsWith('#')) {
            if ((stripInAdBlock || pendingSegIsAd) && unreplacedSet.has(trimmed)) {
              lastDroppedAdBlock = [...pendingMeta, rawLine];
              lastDroppedAdUrl = trimmed;
              strippedCount += 1;
              needsDiscontinuityAfterStrip = true;
              pendingMeta = [];
              pendingSegIsAd = false;
              continue;
            }
            if (needsDiscontinuityAfterStrip) {
              const lastLine = strippedLines.length > 0 ? strippedLines[strippedLines.length - 1].trim() : '';
              if (!lastLine.startsWith('#EXT-X-DISCONTINUITY')) {
                strippedLines.push('#EXT-X-DISCONTINUITY');
              }
              needsDiscontinuityAfterStrip = false;
            }
            if (pendingMeta.length > 0) {
              strippedLines.push(...pendingMeta);
              pendingMeta = [];
            }
            pendingSegIsAd = false;
            strippedLines.push(rawLine);
            keptRegularSegments += 1;
            continue;
          }

          if (pendingMeta.length > 0) {
            strippedLines.push(...pendingMeta);
            pendingMeta = [];
          }
          pendingSegIsAd = false;
          strippedLines.push(rawLine);
        }

        if (keptRegularSegments >= 1) {
          return {
            text: strippedLines.join('\n'),
            swappedCount,
            strippedCount,
            remainingAdUrls: [],
            blockedUrls: remainingAdUrls
          };
        }
        if (lastDroppedAdBlock && lastDroppedAdUrl) {
          let dummySegmentUrl = lastDroppedAdUrl;
          try {
            if (playlistUrl) {
              dummySegmentUrl = new URL('__tw_hab_silent_black.ts', playlistUrl).toString();
            }
          } catch {
            // fallback
          }
          lastDroppedAdBlock[lastDroppedAdBlock.length - 1] = dummySegmentUrl;
          const lastStrippedLine =
            strippedLines.length > 0 ? strippedLines[strippedLines.length - 1].trim() : '';
          if (!lastStrippedLine.startsWith('#EXT-X-DISCONTINUITY')) {
            strippedLines.push('#EXT-X-DISCONTINUITY');
          }
          strippedLines.push(...lastDroppedAdBlock);
          return {
            text: strippedLines.join('\n'),
            swappedCount,
            strippedCount: Math.max(0, strippedCount - 1),
            remainingAdUrls: [],
            blockedUrls: remainingAdUrls
          };
        }
      }

      return {
        text: lines.join('\n'),
        swappedCount,
        strippedCount: 0,
        remainingAdUrls,
        blockedUrls: remainingAdUrls
      };
    }

    function markAdSegmentUrlsBlocked(urls) {
      if (!Array.isArray(urls) || urls.length === 0) return;
      const now = Date.now();
      const expiresAt = now + 60_000;
      for (const [k, exp] of blockedAdSegmentUrls.entries()) {
        if (exp <= now) blockedAdSegmentUrls.delete(k);
      }
      for (let i = 0; i < urls.length; i += 1) {
        blockedAdSegmentUrls.set(urls[i], expiresAt);
      }
    }

    function rememberWarmBackupSession(channel, entry) {
      if (!entry || !entry.mediaUrl) return;
      const now = Date.now();
      warmBackupSessions = warmBackupSessions.filter(
        (s) => s.channel === channel && s.expiresAt > now && s.mediaUrl !== entry.mediaUrl
      );
      warmBackupSessions.unshift({
        channel,
        profileLabel: entry.profileLabel,
        playerType: entry.playerType,
        mediaUrl: entry.mediaUrl,
        resolution: entry.resolution,
        omitCredentials: entry.omitCredentials,
        expiresAt: now + 60_000
      });
      if (warmBackupSessions.length > 3) {
        warmBackupSessions.length = 3;
      }
    }

    let skip2kWaterfallForChannel = false;
    let skip2kWaterfallChannelName = '';

    function isSkip2kWaterfallActive(channel) {
      if (skip2kWaterfallChannelName !== channel) {
        skip2kWaterfallForChannel = false;
        skip2kWaterfallChannelName = channel;
      }
      return skip2kWaterfallForChannel;
    }

    function is2kPlaybackActive() {
      if (cfg.FORCE_H264_COMPAT || sessionForceH264) return false;
      if (isSkip2kWaterfallActive(currentChannel)) return false;
      if (!channelHas2kVariant && activeVideoCodec === 'h264') return false;
      if (activeStreamHeight >= 1440) return true;
      return channelHas2kVariant;
    }

    async function fetchBackupForProfile(channel, profile, signal) {
      const tag = profile.tag || 'web';
      const clientId = profile.clientId || cfg.TWITCH_CLIENT_ID || 'kimne78kx3ncx6brgo4mv6wki5h1ko';
      const playerType = profile.playerType;
      const platform = profile.platform || 'web';
      const allowSource = profile.allowSource === false ? 'false' : 'true';
      const useBgFetch = profile.useBgFetch !== false;
      const omitCredentials = profile.omitCredentials !== false;
      const label = `${tag}:${playerType}/${platform}${allowSource === 'false' ? '(no-src)' : ''}`;

      const token = await fetchAnonymousToken(
        channel,
        clientId,
        playerType,
        platform,
        signal,
        useBgFetch,
        omitCredentials
      );

      const skip2k = isSkip2kWaterfallActive(channel);
      const is2kActive = skip2k ? false : is2kPlaybackActive();
      const forceH264 = Boolean(cfg.FORCE_H264_COMPAT) || sessionForceH264;
      const backupCodecs = forceH264
        ? 'h264'
        : skip2k || (!is2kActive && activeVideoCodec === 'h264')
          ? 'h264,av1,h265'
          : lastSupportedCodecs || 'av1,h265,h264';

      const params = new URLSearchParams({
        allow_source: allowSource,
        allow_audio_only: 'true',
        fast_bread: 'true',
        player_backend: 'mediaplayer',
        cdm: 'wv',
        player: platform === 'android' ? 'twitchandroid' : 'twitchweb',
        supported_codecs: backupCodecs,
        p: String(Math.floor(Math.random() * 9_999_999)),
        sig: token.signature,
        token: token.value
      });

      const masterUrl = `https://usher.ttvnw.net/api/channel/hls/${encodeURIComponent(channel)}.m3u8?${params.toString()}`;
      const masterRes = await profileFetch(masterUrl, { signal }, useBgFetch, omitCredentials);
      if (!masterRes.ok) throw new Error(`Usher HTTP ${masterRes.status}`);

      const masterText = await masterRes.text();
      if (!masterText.includes('#EXTM3U')) throw new Error('Invalid master manifest');

      const requiredCodec = forceH264
        ? 'h264'
        : is2kActive
          ? highResVideoCodec ||
          (activeVideoCodec === 'hevc' || activeVideoCodec === 'av1' ? activeVideoCodec : '')
          : '';
      const candidates = selectCandidateVariantsFromMaster(
        masterText,
        requiredCodec,
        activeStreamHeight,
        is2kActive
      );
      if (candidates.length === 0) {
        throw new Error('No compatible variant');
      }

      const variantController = new AbortController();
      const onOuterAbort = () => variantController.abort();
      if (signal) {
        if (signal.aborted) {
          variantController.abort();
        } else {
          signal.addEventListener('abort', onOuterAbort, { once: true });
        }
      }

      let winnerVariant;
      try {
        winnerVariant = await Promise.any(
          candidates.map(async (variant) => {
            const mediaRes = await profileFetch(variant.url, { signal: variantController.signal }, useBgFetch, omitCredentials);
            if (!mediaRes.ok) throw new Error(`Media HTTP ${mediaRes.status}`);

            const mediaText = await mediaRes.text();
            if (!mediaText.includes('#EXTM3U')) throw new Error('Invalid media playlist');
            if (hasAdMarkers(mediaText)) {
              collectCleanSegmentsFromPlaylist(mediaText);
              if (omitCredentials || playerType === 'picture-by-picture' || playerType === 'autoplay') {
                rememberWarmBackupSession(channel, {
                  profileLabel: label,
                  playerType,
                  mediaUrl: variant.url,
                  resolution: variant.label,
                  omitCredentials
                });
              }
              throw new Error(`${variant.label} contains ads`);
            }

            return {
              mediaUrl: variant.url,
              resolution: variant.label,
              height: variant.height || 0,
              bandwidth: variant.bandwidth || 0,
              text: mediaText
            };
          })
        );
        variantController.abort();
      } catch {
        throw new Error('No ad-free variant');
      } finally {
        if (signal) {
          signal.removeEventListener('abort', onOuterAbort);
        }
      }

      return {
        profileLabel: label,
        playerType,
        platform,
        mediaUrl: winnerVariant.mediaUrl,
        resolution: winnerVariant.resolution,
        text: winnerVariant.text
      };
    }

    async function pollWarmBackupSessions(channel) {
      const now = Date.now();
      warmBackupSessions = warmBackupSessions.filter(
        (s) => s.channel === channel && s.expiresAt > now && !failedBackupProfiles.has(s.profileLabel)
      );
      if (warmBackupSessions.length === 0) return null;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2000);
      try {
        const hit = await Promise.any(
          warmBackupSessions.map(async (session) => {
            const res = await profileFetch(
              session.mediaUrl,
              { signal: controller.signal },
              true,
              session.omitCredentials !== false
            );
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const text = await res.text();
            if (!text.includes('#EXTM3U') || hasAdMarkers(text)) {
              throw new Error('still ads');
            }
            return { session, text };
          })
        );
        controller.abort();
        lastActiveBackupProfile = hit.session.profileLabel || '';
        backupSession = {
          channel,
          profileLabel: hit.session.profileLabel || '',
          mediaUrl: hit.session.mediaUrl,
          playerType: hit.session.playerType,
          resolution: hit.session.resolution,
          expiresAt: Date.now() + 300_000
        };
        return { text: hit.text, resolution: hit.session.resolution };
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    }

    async function tryFetchBackupPlaylist(channel) {
      const now = Date.now();

      if (
        backupSession &&
        backupSession.channel === channel &&
        backupSession.expiresAt > now &&
        !failedBackupProfiles.has(backupSession.profileLabel)
      ) {
        const cacheController = new AbortController();
        const cacheTimer = setTimeout(() => cacheController.abort(), 2000);
        try {
          const cachedRes = await profileFetch(backupSession.mediaUrl, { signal: cacheController.signal }, true, true);
          if (cachedRes.ok) {
            const cachedText = await cachedRes.text();
            if (cachedText.includes('#EXTM3U') && !hasAdMarkers(cachedText)) {
              lastActiveBackupProfile = backupSession.profileLabel || '';
              return { text: cachedText, resolution: backupSession.resolution };
            }
          }
        } catch {
          // ignore
        } finally {
          clearTimeout(cacheTimer);
        }
        backupSession = null;
      }

      const warmHit = await pollWarmBackupSessions(channel);
      if (warmHit) {
        return warmHit;
      }

      if (activeWaterfallPromise && activeWaterfallChannel === channel) {
        return activeWaterfallPromise;
      }

      if (now < backupCooldownUntil) {
        return null;
      }

      const playback2k = is2kPlaybackActive();
      const waterfallBudgetMs = playback2k ? 1300 : 1800;

      const allProfiles = Array.isArray(cfg.BACKUP_PROFILES) ? cfg.BACKUP_PROFILES.slice() : [];
      const getProfileKey = (p) =>
        `${p.tag || 'web'}:${p.playerType}/${p.platform || 'web'}${p.allowSource === false ? '(no-src)' : ''}`;
      const activeProfiles = allProfiles.filter((p) => !failedBackupProfiles.has(getProfileKey(p)));

      const masterController = new AbortController();
      activeWaterfallController = masterController;
      activeWaterfallChannel = channel;

      async function runWaterfallPhase(profilesList, budgetMs) {
        if (!profilesList || profilesList.length === 0) return { winner: null };
        const phaseController = new AbortController();
        const onMasterAbort = () => phaseController.abort();
        masterController.signal.addEventListener('abort', onMasterAbort, { once: true });
        const phaseTimer = setTimeout(() => phaseController.abort(), budgetMs);

        try {
          const winner = await Promise.any(
            profilesList.map((profile) => fetchBackupForProfile(channel, profile, phaseController.signal))
          );
          phaseController.abort();
          return { winner };
        } catch {
          return { winner: null };
        } finally {
          clearTimeout(phaseTimer);
          masterController.signal.removeEventListener('abort', onMasterAbort);
        }
      }

      activeWaterfallPromise = (async () => {
        try {
          let winner = null;

          if (activeProfiles.length > 0 && !masterController.signal.aborted) {
            const preferredProfile = preferredProfileKey
              ? activeProfiles.find((p) => getProfileKey(p) === preferredProfileKey)
              : null;
            const remainingProfiles = preferredProfile
              ? activeProfiles.filter((p) => p !== preferredProfile)
              : activeProfiles;

            if (preferredProfile) {
              const pPref = await runWaterfallPhase([preferredProfile], 950);
              winner = pPref.winner;
            }

            if (!winner && remainingProfiles.length > 0 && !masterController.signal.aborted) {
              const firstBatch = remainingProfiles.slice(0, 4);
              const secondBatch = remainingProfiles.slice(4);
              const p1 = await runWaterfallPhase(firstBatch, waterfallBudgetMs);
              winner = p1.winner;
              if (!winner && secondBatch.length > 0 && !masterController.signal.aborted) {
                const p2 = await runWaterfallPhase(secondBatch, waterfallBudgetMs);
                winner = p2.winner;
              }
            }
          }

          if (!winner && playback2k && channel === currentChannel && !masterController.signal.aborted) {
            isSkip2kWaterfallActive(channel);
            skip2kWaterfallForChannel = true;
            const pFallback = await runWaterfallPhase(activeProfiles.slice(0, 4), 1800);
            winner = pFallback.winner;
          }

          if (channel !== currentChannel) {
            return null;
          }

          if (winner) {
            backupCooldownUntil = 0;
            lastActiveBackupProfile = winner.profileLabel || '';
            if (winner.profileLabel) {
              preferredProfileKey = winner.profileLabel;
              if (bgBridgeChannel) {
                try {
                  bgBridgeChannel.postMessage({
                    type: 'bg-winning-profile',
                    profile: winner.profileLabel
                  });
                } catch {
                  // ignore
                }
              }
            }
            backupSession = {
              channel,
              profileLabel: winner.profileLabel || '',
              mediaUrl: winner.mediaUrl,
              playerType: winner.playerType,
              resolution: winner.resolution,
              expiresAt: Date.now() + 300_000
            };
            logDebug('info', `Backup hit via "${winner.profileLabel}" (${winner.resolution})`);
            return { text: winner.text, resolution: winner.resolution };
          }

          const cooldownMs = Date.now() - channelOpenedAt < 15_000 ? 700 : 2500;
          backupCooldownUntil = Date.now() + cooldownMs;
          return null;
        } finally {
          if (activeWaterfallController === masterController) {
            activeWaterfallController = null;
            activeWaterfallPromise = null;
            activeWaterfallChannel = '';
          }
        }
      })();

      return activeWaterfallPromise;
    }

    async function handleMediaPlaylist(input, init, url) {
      const normUrl = normalizeMediaUrlKey(url);
      const detectedCodec = playlistCodecMap.get(url) || playlistCodecMap.get(normUrl) || '';
      if (detectedCodec) {
        activeVideoCodec = detectedCodec;
      }
      const detectedHeight = playlistResolutionMap.get(url) || playlistResolutionMap.get(normUrl) || 0;
      if (detectedHeight > 0) {
        activeStreamHeight = detectedHeight;
      } else if (activeStreamHeight === 0 && maxMasterHeight >= 1440 && activeVideoCodec !== 'h264') {
        activeStreamHeight = maxMasterHeight;
      }

      const requestChannel = currentChannel;
      const originalResponse = await originalFetch(input, init);
      if (!originalResponse.ok) {
        return originalResponse;
      }

      const originalText = await originalResponse.text();
      if (requestChannel && requestChannel !== currentChannel) {
        return createPlaylistResponse(originalText, originalResponse.status, originalResponse.statusText);
      }

      if (!hasAdMarkers(originalText)) {
        if (adActive || wasServingBackup) {
          cleanPlaylistStreak += 1;
          const adBreakEnded = cleanPlaylistStreak >= 3 && Date.now() - lastAdDetectedAt >= 4000;
          if (!adBreakEnded) {
            return createPlaylistResponse(
              applyHlsContinuity(originalText, false),
              originalResponse.status,
              originalResponse.statusText
            );
          }
          cleanPlaylistStreak = 0;
          const isTransitionBack = wasServingBackup || adActive;
          backupCooldownUntil = 0;
          wasServingBackup = false;
          adActive = false;
          return createPlaylistResponse(
            applyHlsContinuity(originalText, isTransitionBack),
            originalResponse.status,
            originalResponse.statusText
          );
        }
        cleanPlaylistStreak = 0;
        backupCooldownUntil = 0;
        if (!discontinuityAnchorUrl && discontinuitySeqOffset === 0 && mediaSeqOffset === 0) {
          const seqMatch = originalText.match(/^#EXT-X-MEDIA-SEQUENCE:(\d+)/m);
          if (seqMatch) {
            const rawSeq = Number.parseInt(seqMatch[1], 10);
            if (Number.isFinite(rawSeq) && rawSeq > lastEmittedMediaSeq) {
              lastEmittedMediaSeq = rawSeq;
            }
          }
          return createPlaylistResponse(originalText, originalResponse.status, originalResponse.statusText);
        }
        return createPlaylistResponse(
          applyHlsContinuity(originalText, false),
          originalResponse.status,
          originalResponse.statusText
        );
      }

      if (!currentChannel) {
        return createPlaylistResponse(originalText, originalResponse.status, originalResponse.statusText);
      }

      cleanPlaylistStreak = 0;
      lastAdDetectedAt = Date.now();
      adActive = true;

      const activeChannel = currentChannel;
      const backup = await tryFetchBackupPlaylist(activeChannel);
      if (activeChannel !== currentChannel) {
        return createPlaylistResponse(originalText, originalResponse.status, originalResponse.statusText);
      }

      if (backup) {
        cleanPlaylistStreak = 0;
        lastAdDetectedAt = Date.now();
        const isTransitionToBackup = !wasServingBackup;
        wasServingBackup = true;
        return createPlaylistResponse(applyHlsContinuity(backup.text, isTransitionToBackup), 200, 'OK');
      }

      const isFallbackTransition = wasServingBackup;
      const swapResult = swapAdSegmentsInPlaylist(originalText, Boolean(cfg.STRICT_MODE), url);

      if (swapResult.swappedCount > 0 && swapResult.remainingAdUrls.length === 0 && swapResult.strippedCount === 0) {
        cleanPlaylistStreak = 0;
        lastAdDetectedAt = Date.now();
        wasServingBackup = true;
        return createPlaylistResponse(applyHlsContinuity(swapResult.text, isFallbackTransition), 200, 'OK');
      }

      wasServingBackup = false;

      if (cfg.STRICT_MODE) {
        const urlsToBlock =
          swapResult.blockedUrls && swapResult.blockedUrls.length > 0
            ? swapResult.blockedUrls
            : swapResult.remainingAdUrls;
        if (urlsToBlock.length > 0) {
          markAdSegmentUrlsBlocked(urlsToBlock);
        }
        if (urlsToBlock.length > 0 || swapResult.strippedCount > 0) {
          backupCooldownUntil =
            Date.now() + (Date.now() - channelOpenedAt < 15_000 ? 700 : warmBackupSessions.length > 0 ? 800 : 1800);
        }
        cleanPlaylistStreak = 0;
        lastAdDetectedAt = Date.now();
        return createPlaylistResponse(
          applyHlsContinuity(swapResult.text, isFallbackTransition),
          originalResponse.status,
          originalResponse.statusText
        );
      }

      return createPlaylistResponse(
        applyHlsContinuity(originalText, isFallbackTransition),
        originalResponse.status,
        originalResponse.statusText
      );
    }

    async function handleUsherMasterPlaylist(input, init, _channel, url) {
      try {
        const parsed = new URL(url);
        const origCodecs = parsed.searchParams.get('supported_codecs');
        if (origCodecs) {
          lastSupportedCodecs = origCodecs;
        }
      } catch {
        // ignore
      }

      const res = await originalFetch(input, init);
      if (!res.ok) return res;
      const masterText = await res.text();
      recordMasterPlaylistCodecs(masterText);
      // Do not launch eager backup profile requests here; fetch on-demand only when ad markers appear
      return createPlaylistResponse(masterText, res.status, res.statusText);
    }

    g.fetch = function hookedFetch(input, init) {
      const url = extractRequestUrl(input);

      if (EDGE_ADS_REGEX.test(url)) {
        return Promise.resolve(
          new Response('', {
            status: 200,
            statusText: 'OK',
            headers: { 'Content-Type': 'application/json' }
          })
        );
      }

      if (/\/__tw_hab_silent_black\.ts(?:\?|$)/i.test(url)) {
        return Promise.resolve(
          new Response(SILENT_BLACK_TS, {
            status: 200,
            statusText: 'OK',
            headers: { 'Content-Type': 'video/mp2t' }
          })
        );
      }
      const blockedExp = blockedAdSegmentUrls.get(url);
      if (blockedExp) {
        if (blockedExp > Date.now()) {
          return Promise.resolve(
            new Response(SILENT_BLACK_TS, {
              status: 200,
              statusText: 'OK',
              headers: { 'Content-Type': 'video/mp2t' }
            })
          );
        }
        blockedAdSegmentUrls.delete(url);
      }

      const usherMatch = url.match(USHER_CHANNEL_REGEX);
      if (usherMatch) {
        const channel = decodeURIComponent(usherMatch[1]).toLowerCase();
        if (currentChannel !== channel) {
          resetChannelState(channel);
        }
        return handleUsherMasterPlaylist(input, init, channel, url);
      }

      if (
        !USHER_HOST_REGEX.test(url) &&
        MEDIA_PLAYLIST_REGEX.test(url) &&
        !VOD_REGEX.test(url) &&
        !SEGMENT_REGEX.test(url)
      ) {
        return handleMediaPlaylist(input, init, url);
      }

      return originalFetch(input, init);
    };
  }

  installFetchHook(CONFIG, 'Main', window);

  const OriginalURL = window.URL;
  const originalCreateObjectURL = OriginalURL.createObjectURL.bind(OriginalURL);
  const originalRevokeObjectURL = OriginalURL.revokeObjectURL.bind(OriginalURL);
  const protectedWorkerBlobUrls = new Set();
  const untypedWorkerBlobs = new Map();
  const MAX_TRACKED_BLOBS = 32;
  const MAX_WORKER_BLOB_BYTES = 512 * 1024;

  function forgetTrackedBlob(url) {
    const entry = untypedWorkerBlobs.get(url);
    if (!entry) return;
    clearTimeout(entry.timer);
    untypedWorkerBlobs.delete(url);
  }

  OriginalURL.createObjectURL = function patchedCreateObjectURL(obj) {
    const url = originalCreateObjectURL(obj);
    try {
      if (obj instanceof Blob && !obj.type && obj.size > 0 && obj.size <= MAX_WORKER_BLOB_BYTES) {
        if (untypedWorkerBlobs.size >= MAX_TRACKED_BLOBS) {
          const oldestUrl = untypedWorkerBlobs.keys().next().value;
          if (oldestUrl !== undefined) forgetTrackedBlob(oldestUrl);
        }
        const timer = setTimeout(() => {
          untypedWorkerBlobs.delete(url);
        }, 30000);
        untypedWorkerBlobs.set(url, { blob: obj, timer });
      }
    } catch {
      // ignore
    }
    return url;
  };

  OriginalURL.revokeObjectURL = function patchedRevokeObjectURL(url) {
    if (protectedWorkerBlobUrls.has(url)) {
      setTimeout(() => {
        protectedWorkerBlobUrls.delete(url);
        forgetTrackedBlob(url);
        try {
          originalRevokeObjectURL(url);
        } catch {
          // ignore
        }
      }, 10000);
      return;
    }
    forgetTrackedBlob(url);
    try {
      return originalRevokeObjectURL(url);
    } catch {
      return undefined;
    }
  };

  const OriginalWorker = window.Worker;
  if (typeof OriginalWorker !== 'function') {
    return;
  }

  function isTargetPlayerWorker(urlStr) {
    return (
      urlStr.startsWith('blob:') ||
      urlStr.startsWith('/') ||
      /amazon-ivs|wasmworker|twitch.*worker|hls.*worker/i.test(urlStr) ||
      /^https?:\/\/[^/]*(twitch\.tv|twitchcdn\.net|ttvnw\.net|jtvnw\.net|cloudfront\.net)\//i.test(urlStr)
    );
  }

  function resolveWorkerUrl(urlStr) {
    if (urlStr.startsWith('blob:') || urlStr.startsWith('data:')) {
      return urlStr;
    }
    try {
      return new URL(urlStr, window.location.href).href;
    } catch {
      return urlStr;
    }
  }

  function buildWorkerBootstrapSource(originalUrl, isModuleWorker) {
    CONFIG.INITIAL_CHANNEL = getChannelFromLocation() || CONFIG.INITIAL_CHANNEL;
    const configJson = JSON.stringify(CONFIG);
    const serializedHook = installFetchHook.toString();
    const safeUrlJson = JSON.stringify(originalUrl);

    if (isModuleWorker) {
      return `
${serializedHook}
installFetchHook(${configJson}, 'Worker');
import(${safeUrlJson}).catch(function (err) {
  console.error('[StreamPreviews][Adblock][Worker] Module import failed:', err);
});
`;
    }

    return `
${serializedHook}
installFetchHook(${configJson}, 'Worker');
(function () {
  var targetUrl = ${safeUrlJson};
  try {
    importScripts(targetUrl);
  } catch (err) {
    if (typeof targetUrl === 'string' && targetUrl.indexOf('blob:') === 0) {
      try {
        var xhr = new XMLHttpRequest();
        xhr.open('GET', targetUrl, false);
        xhr.send(null);
        var typedBlob = new Blob([xhr.responseText], { type: 'application/javascript' });
        var typedUrl = URL.createObjectURL(typedBlob);
        try {
          importScripts(typedUrl);
          return;
        } finally {
          setTimeout(function () {
            try { URL.revokeObjectURL(typedUrl); } catch (_) {}
          }, 10000);
        }
      } catch (fallbackErr) {
        console.warn('[StreamPreviews][Adblock][Worker] blob fallback failed:', fallbackErr);
      }
    }
    console.warn('[StreamPreviews][Adblock][Worker] importScripts failed:', err);
  }
})();
`;
  }

  function PatchedWorker(scriptURL, options) {
    const rawUrlStr = typeof scriptURL === 'string' ? scriptURL : String(scriptURL);

    if (!isTargetPlayerWorker(rawUrlStr)) {
      return new OriginalWorker(scriptURL, options);
    }

    const isModuleWorker = Boolean(options && options.type === 'module');
    let effectiveUrl = resolveWorkerUrl(rawUrlStr);
    let tempTypedBlobUrl = '';

    if (rawUrlStr.startsWith('blob:')) {
      protectedWorkerBlobUrls.add(rawUrlStr);
      // Firefox rejects empty-MIME blob URLs inside importScripts(); wrap untyped JS blobs with application/javascript
      const tracked = untypedWorkerBlobs.get(rawUrlStr);
      if (tracked && tracked.blob) {
        try {
          const typedBlob = new Blob([tracked.blob], { type: 'application/javascript' });
          tempTypedBlobUrl = originalCreateObjectURL(typedBlob);
          effectiveUrl = tempTypedBlobUrl;
        } catch {
          tempTypedBlobUrl = '';
        }
      }
    }

    try {
      const bootstrapCode = buildWorkerBootstrapSource(effectiveUrl, isModuleWorker);
      const blob = new Blob([bootstrapCode], { type: 'application/javascript' });
      const injectedBlobUrl = originalCreateObjectURL(blob);
      const worker = new OriginalWorker(injectedBlobUrl, options);

      setTimeout(() => {
        try {
          originalRevokeObjectURL(injectedBlobUrl);
        } catch {
          // ignore
        }
        if (tempTypedBlobUrl) {
          try {
            originalRevokeObjectURL(tempTypedBlobUrl);
          } catch {
            // ignore
          }
        }
      }, 10000);

      return worker;
    } catch {
      if (tempTypedBlobUrl) {
        try {
          originalRevokeObjectURL(tempTypedBlobUrl);
        } catch {
          // ignore
        }
      }
      return new OriginalWorker(scriptURL, options);
    }
  }

  PatchedWorker.prototype = OriginalWorker.prototype;
  Object.setPrototypeOf(PatchedWorker, OriginalWorker);
  window.Worker = PatchedWorker;
})();
