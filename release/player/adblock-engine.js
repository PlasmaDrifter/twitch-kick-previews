(() => {
  "use strict";

  const TWITCH_GQL_URL = "https://gql.twitch.tv/gql";
  const TWITCH_CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko";
  const ANDROID_CLIENT_ID = "kd1unb4b3q4t58fwlpcbzcbnm76a8fp";

  const AD_MARKERS = [
    "twitch-stitched-ad",
    "stitched-ad",
    "x-tv-twitch-ad",
    "scte35-out",
    "amazon-ad",
    "ext-x-scte35-out",
    "ext-x-twitch-ad"
  ];

  const MAX_SAFE_TIMELINE_JUMP_SECONDS = 30;
  const TOKEN_CACHE_TTL_MS = 60000;
  const TOKEN_CACHE_LIMIT = 60;
  const MP4_INIT_CACHE_TTL_MS = 60000;
  const MP4_INIT_CACHE_LIMIT = 64;
  const PTS_PROBE_CACHE_TTL_MS = 60000;
  const PTS_PROBE_CACHE_LIMIT = 128;
  const VERIFIED_PTS_PROFILE_TTL_MS = 20000;
  const VERIFIED_PTS_PROFILE_LIMIT = 64;
  const PRIMARY_SEQUENCE_WATERMARK_LIMIT = 256;
  const BACKUP_PROFILE_COOLDOWN_MS = 20000;
  const BACKUP_URL_CACHE_LIMIT = 16;
  const LAST_CLEAN_SEGMENT_LIMIT = 16;
  const STAGE2_COOLDOWN_LIMIT = 32;
  const PROBE_TIMEOUT_MS = 250;
  const INIT_MAX_PROBE_BYTES = 16384;
  const PTS_MAX_PROBE_BYTES = 32768;
  const HANDOFF_STALL_MIN_DELIVERIES = 2;
  const HANDOFF_STALL_MIN_MS = 3500;
  const AD_HOLD_WINDOW_MS = 7000;
  const ZERO_LIVE_FALLBACK_THRESHOLD_MS = 5000;
  const STAGE2_FAIL_COOLDOWN_MS = 12000;
  const STAGE2_REQUEST_TIMEOUT_MS = 1400;
  const STAGE2_WATERFALL_BUDGET_MS = 1600;

  const TS_PACKET_SIZE = 188;
  const TS_SYNC_BYTE = 0x47;
  const MPEG_PTS_CLOCK_HZ = 90000;
  const MPEG_TS_WRAP_SECONDS = (2 ** 33) / MPEG_PTS_CLOCK_HZ;

  const PLAYBACK_TOKEN_QUERY = [
    "query PlaybackAccessToken_Template($login: String!, $isLive: Boolean!, $playerType: String!, $platform: String!) {",
    '  streamPlaybackAccessToken(channelName: $login, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isLive) {',
    "    value signature __typename",
    "  }",
    "}"
  ].join("\n");

  // Full-resolution profiles stay first so hover/pin previews keep 480p/1080p quality
  // instead of falling down to 360p-capped profiles (pbp/autoplay).
  const TWITCH_PROFILES = [
    { key: "ps4:site/web", id: "ps4", clientId: TWITCH_CLIENT_ID, platform: "web", playerType: "site", allowSource: true },
    { key: "android:mobile/web", id: "android", clientId: TWITCH_CLIENT_ID, platform: "web", playerType: "mobile", allowSource: true },
    { key: "web-frontpage:frontpage/web", id: "frontpage", clientId: TWITCH_CLIENT_ID, platform: "web", playerType: "frontpage", allowSource: true },
    { key: "embed:embed/web", id: "embed", clientId: TWITCH_CLIENT_ID, platform: "web", playerType: "embed", allowSource: true },
    { key: "popout:popout/web", id: "popout", clientId: TWITCH_CLIENT_ID, platform: "web", playerType: "popout", allowSource: true },
    { key: "web-mobile:mobile_web/web", id: "mobile_web", clientId: TWITCH_CLIENT_ID, platform: "web", playerType: "mobile_web", allowSource: true },
    { key: "web-channel-home:channel_home_live/web", id: "channel_home_live", clientId: TWITCH_CLIENT_ID, platform: "web", playerType: "channel_home_live", allowSource: true },
    { key: "android-mobile-feed:mobile_feed/android", id: "android-feed", clientId: ANDROID_CLIENT_ID, platform: "android", playerType: "mobile_feed", allowSource: true },
    { key: "web-thunderdome:thunderdome/web", id: "thunderdome", clientId: TWITCH_CLIENT_ID, platform: "web", playerType: "thunderdome", allowSource: true },
    { key: "pbp:picture-by-picture/web", id: "pbp", clientId: TWITCH_CLIENT_ID, platform: "web", playerType: "picture-by-picture", allowSource: true },
    { key: "autoplay:autoplay/web", id: "autoplay", clientId: TWITCH_CLIENT_ID, platform: "web", playerType: "autoplay", allowSource: false }
  ];

  function setBoundedMapEntry(map, key, value, limit) {
    if (map.has(key)) {
      map.delete(key);
    } else if (map.size >= limit) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) {
        map.delete(oldestKey);
      }
    }
    map.set(key, value);
  }

  function generateDeviceId() {
    const chars = "0123456789abcdefghijklmnopqrstuvwxyz";
    let id = "";
    for (let i = 0; i < 32; i += 1) {
      id += chars[Math.floor(Math.random() * chars.length)];
    }
    return id;
  }

  function hasAdMarkers(manifest) {
    if (typeof manifest !== "string" || manifest.length === 0) return false;
    const lower = manifest.toLowerCase();
    return AD_MARKERS.some((marker) => lower.includes(marker));
  }

  function getMatchedAdMarkers(manifest) {
    if (typeof manifest !== "string" || manifest.length === 0) return [];
    const lower = manifest.toLowerCase();
    return AD_MARKERS.filter((marker) => lower.includes(marker));
  }

  function isMasterPlaylist(manifest) {
    return typeof manifest === "string" && manifest.includes("#EXT-X-STREAM-INF");
  }

  function isMediaPlaylist(manifest) {
    return typeof manifest === "string" && (manifest.includes("#EXTINF:") || manifest.includes("#EXT-X-TARGETDURATION"));
  }

  function extractChannelFromUrl(url) {
    if (typeof url === "string") {
      const match = url.match(/\/api\/(?:v\d+\/)?channel\/hls\/([a-z0-9_]{1,25})\.m3u8/i);
      if (match) {
        return match[1].toLowerCase();
      }
    }
    return null;
  }

  function lineContainsAdTag(line) {
    return hasAdMarkers(line);
  }

  function isLlhlsTrailingTag(line) {
    return (
      line.startsWith("#EXT-X-PART:") ||
      line.startsWith("#EXT-X-PRELOAD-HINT:") ||
      line.startsWith("#EXT-X-RENDITION-REPORT:")
    );
  }

  function isPlaylistTrailingMetadataTag(line) {
    return (
      line.startsWith("#EXT-X-DATERANGE:") ||
      line.startsWith("#EXT-X-SERVER-CONTROL:") ||
      line.startsWith("#EXT-X-PART-INF:") ||
      line.startsWith("#EXT-X-SKIP:") ||
      (line.startsWith("#EXT-X-TWITCH-") && !line.startsWith("#EXT-X-TWITCH-PREFETCH:"))
    );
  }

  function isSegmentScopedTag(line) {
    return (
      line.startsWith("#EXTINF:") ||
      line.startsWith("#EXT-X-PROGRAM-DATE-TIME:") ||
      line.startsWith("#EXT-X-DISCONTINUITY") ||
      line.startsWith("#EXT-X-BYTERANGE:") ||
      line.startsWith("#EXT-X-KEY:") ||
      line.startsWith("#EXT-X-MAP:") ||
      line.startsWith("#EXT-X-PART:") ||
      line.startsWith("#EXT-X-PRELOAD-HINT:") ||
      line === "#EXT-X-GAP"
    );
  }

  function nextSegmentLooksLive(lines, discontinuityIndex) {
    for (let j = discontinuityIndex + 1; j < lines.length; j += 1) {
      const next = lines[j];
      if (!next) continue;
      if (next.startsWith("#EXT-X-SCTE35-IN")) return true;
      if (lineContainsAdTag(next)) return false;
      if (next.startsWith("#EXTINF:")) {
        return next.toLowerCase().includes(",live");
      }
      if (!next.startsWith("#")) {
        return false;
      }
    }
    return false;
  }

  function resolveAbsoluteUri(rawUri, baseUrl) {
    if (typeof rawUri !== "string" || !rawUri) return rawUri;
    if (!baseUrl) return rawUri;
    try {
      return new URL(rawUri, baseUrl).href;
    } catch {
      return rawUri;
    }
  }

  function resolveTagUriAttribute(tag, baseUrl) {
    if (!baseUrl || typeof tag !== "string") return tag;
    if (!tag.startsWith("#EXT-X-MAP:") && !tag.startsWith("#EXT-X-KEY:")) return tag;
    return tag.replace(/URI="([^"]+)"/, (_m, rawUri) => `URI="${resolveAbsoluteUri(rawUri, baseUrl)}"`);
  }

  function resolveMediaPlaylistUris(manifest, baseUrl) {
    if (!baseUrl || typeof manifest !== "string") return manifest;
    const uriTagRe = /^#(EXT-X-MAP|EXT-X-KEY|EXT-X-PART|EXT-X-PRELOAD-HINT|EXT-X-RENDITION-REPORT):/i;
    return manifest
      .split(/\r?\n/)
      .map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return line;
        if (trimmed.startsWith("#")) {
          if (uriTagRe.test(trimmed)) {
            return line.replace(/URI="([^"]+)"/i, (_, rawUri) => `URI="${resolveAbsoluteUri(rawUri, baseUrl)}"`);
          }
          return line;
        }
        return resolveAbsoluteUri(trimmed, baseUrl);
      })
      .join("\n");
  }

  function normalizePlaylistIdentity(rawUrl) {
    if (typeof rawUrl !== "string" || !rawUrl) return "";
    try {
      const parsed = new URL(rawUrl, "https://localhost");
      return `${parsed.origin}${parsed.pathname}`;
    } catch {
      return rawUrl.split("?")[0];
    }
  }

  function getSegmentContainerExt(uri) {
    try {
      const pathname = new URL(uri, "https://example.invalid").pathname.toLowerCase();
      const match = pathname.match(/\.(ts|m4s|mp4|aac|fmp4)$/);
      return match ? match[1] : "";
    } catch {
      return "";
    }
  }

  function parseMediaPlaylist(manifest) {
    const lines = String(manifest || "").split(/\r?\n/);
    const headers = [];
    const segments = [];
    const trailingTags = [];
    const orphanedSegmentTags = [];
    const footers = [];

    let pendingTags = [];
    let mediaSequence = 0;
    let hasExplicitMediaSequence = false;
    let hasInvalidMediaSequence = false;
    let discontinuitySequence = 0;
    let hasExplicitDiscontinuitySequence = false;
    let hasInvalidDiscontinuitySequence = false;
    let targetDuration = null;
    let hasInvalidTargetDuration = false;
    let seenFirstSegment = false;
    let inAdRange = false;
    let seenAdSegmentInRange = false;
    let adRangeRemainingSec = null;
    let adRangeEndMs = null;
    let adTagLines = 0;
    const adRangeIds = [];
    let prevSegmentByteRange = null;
    let sawTrailingPrefetchInPending = false;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (line.trim() === "") continue;

      if (line.startsWith("#EXT-X-TARGETDURATION:")) {
        const rawVal = (line.split(":")[1] || "").trim();
        const parsedDur = Number(rawVal);
        if (!/^\d+$/.test(rawVal) || !Number.isInteger(parsedDur) || parsedDur <= 0) {
          hasInvalidTargetDuration = true;
        } else {
          targetDuration = parsedDur;
        }
        if (!seenFirstSegment) {
          headers.push(line);
        }
        continue;
      }

      if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) {
        hasExplicitMediaSequence = true;
        const rawVal = (line.split(":")[1] || "").trim();
        const parsedSeq = Number(rawVal);
        if (!/^\d+$/.test(rawVal) || !Number.isInteger(parsedSeq) || parsedSeq < 0) {
          hasInvalidMediaSequence = true;
        } else {
          mediaSequence = parsedSeq;
        }
        if (!seenFirstSegment) {
          headers.push(line);
        }
        continue;
      }

      if (line.startsWith("#EXT-X-DISCONTINUITY-SEQUENCE:")) {
        hasExplicitDiscontinuitySequence = true;
        const rawVal = (line.split(":")[1] || "").trim();
        const parsedDisc = Number(rawVal);
        if (!/^\d+$/.test(rawVal) || !Number.isInteger(parsedDisc) || parsedDisc < 0) {
          hasInvalidDiscontinuitySequence = true;
        } else {
          discontinuitySequence = parsedDisc;
        }
        if (!seenFirstSegment) {
          headers.push(line);
        } else {
          pendingTags.push(line);
        }
        continue;
      }

      if (line.startsWith("#EXT-X-ENDLIST")) {
        footers.push(line);
        continue;
      }

      if (line.startsWith("#")) {
        if (lineContainsAdTag(line)) {
          adTagLines += 1;
        }
        if (line.startsWith("#EXT-X-DATERANGE:") && lineContainsAdTag(line)) {
          const idMatch = line.match(/\bID="([^"]+)"/i);
          if (idMatch && !adRangeIds.includes(idMatch[1])) {
            adRangeIds.push(idMatch[1]);
          }
          const isQuartile = /twitch-ad-quartile|X-TV-TWITCH-AD-QUARTILE/i.test(line);
          const durMatch = line.match(/(?:PLANNED-DURATION|DURATION)=([0-9.]+)/i);
          const parsedDur = durMatch ? Number.parseFloat(durMatch[1]) : null;
          const startMatch = line.match(/\bSTART-DATE="([^"]+)"/i);
          const endMatch = line.match(/\bEND-DATE="([^"]+)"/i);
          const startMs = startMatch ? Date.parse(startMatch[1]) : NaN;
          const endMs = endMatch
            ? Date.parse(endMatch[1])
            : (Number.isFinite(startMs) && Number.isFinite(parsedDur)
              ? startMs + parsedDur * 1000
              : NaN);

          if (!inAdRange) {
            inAdRange = true;
            seenAdSegmentInRange = false;
            adRangeRemainingSec = Number.isFinite(parsedDur) ? parsedDur : null;
            adRangeEndMs = Number.isFinite(endMs) ? endMs : null;
          } else if (!isQuartile) {
            // Do not let nested quartile sub-tags shrink the parent stitched-ad duration.
            if (Number.isFinite(parsedDur) && (adRangeRemainingSec === null || parsedDur > adRangeRemainingSec)) {
              adRangeRemainingSec = parsedDur;
            }
            if (Number.isFinite(endMs) && (adRangeEndMs === null || endMs > adRangeEndMs)) {
              adRangeEndMs = endMs;
            }
          }
          continue;
        }
        if (line.startsWith("#EXT-X-SCTE35-OUT")) {
          inAdRange = true;
          seenAdSegmentInRange = false;
          adRangeRemainingSec = null;
          adRangeEndMs = null;
          continue;
        }
        if (line.startsWith("#EXT-X-SCTE35-IN")) {
          inAdRange = false;
          seenAdSegmentInRange = false;
          adRangeRemainingSec = null;
          adRangeEndMs = null;
          continue;
        }
        if (line.startsWith("#EXT-X-TWITCH-PREFETCH:")) {
          sawTrailingPrefetchInPending = true;
          if (inAdRange || lineContainsAdTag(line)) {
            if (pendingTags.length > 0 && pendingTags[pendingTags.length - 1].startsWith("#EXT-X-PROGRAM-DATE-TIME:")) {
              pendingTags.pop();
            }
            continue;
          }
        }
        if (line.startsWith("#EXT-X-DISCONTINUITY") && inAdRange && seenAdSegmentInRange) {
          if (nextSegmentLooksLive(lines, i)) {
            inAdRange = false;
            seenAdSegmentInRange = false;
            adRangeRemainingSec = null;
            adRangeEndMs = null;
          }
        }
        if (!seenFirstSegment && !isSegmentScopedTag(line)) {
          headers.push(line);
        } else {
          pendingTags.push(line);
        }
        continue;
      }

      seenFirstSegment = true;
      const tagHasAd = pendingTags.some((tag) => lineContainsAdTag(tag));
      const segPdtTag = pendingTags.find((t) => t.startsWith("#EXT-X-PROGRAM-DATE-TIME:"));
      const segPdtParsed = segPdtTag ? Date.parse(segPdtTag.slice(25).trim()) : NaN;
      const segPdtMs = Number.isFinite(segPdtParsed) ? segPdtParsed : null;
      if (
        inAdRange &&
        !tagHasAd &&
        !lineContainsAdTag(line) &&
        segPdtMs !== null &&
        adRangeEndMs !== null &&
        segPdtMs >= adRangeEndMs + 500
      ) {
        inAdRange = false;
        seenAdSegmentInRange = false;
        adRangeRemainingSec = null;
        adRangeEndMs = null;
      }
      const isAd = inAdRange || tagHasAd || lineContainsAdTag(line);

      if (isAd && inAdRange) {
        seenAdSegmentInRange = true;
        if (typeof adRangeRemainingSec === "number" && Number.isFinite(adRangeRemainingSec)) {
          const extinfLine = pendingTags.find((t) => t.startsWith("#EXTINF:"));
          const segDur = extinfLine ? Number.parseFloat(extinfLine.slice(8).split(",")[0]) : 0;
          if (Number.isFinite(segDur) && segDur > 0) {
            adRangeRemainingSec -= segDur;
            if (adRangeRemainingSec <= 0.05) {
              inAdRange = false;
              seenAdSegmentInRange = false;
              adRangeRemainingSec = null;
            }
          }
        }
      }

      const cleanTags = pendingTags
        .filter((tag) => !lineContainsAdTag(tag) || tag.startsWith("#EXTINF:"))
        .map((tag) => {
          if (tag.startsWith("#EXTINF:") && lineContainsAdTag(tag)) {
            const commaIdx = tag.indexOf(",");
            return commaIdx !== -1 ? `${tag.slice(0, commaIdx + 1)}live` : tag;
          }
          return tag;
        });

      const extinfTag = cleanTags.find((t) => t.startsWith("#EXTINF:"));
      const durRaw = extinfTag ? extinfTag.slice(8).split(",")[0].trim() : "";
      const duration = /^\d+(?:\.\d+)?$/.test(durRaw) ? Number(durRaw) : null;
      const pdtTag = cleanTags.find((t) => t.startsWith("#EXT-X-PROGRAM-DATE-TIME:"));
      const pdtParsed = pdtTag ? Date.parse(pdtTag.slice(25).trim()) : NaN;
      const pdtMs = Number.isFinite(pdtParsed) ? pdtParsed : null;
      const brTag = cleanTags.find((t) => t.startsWith("#EXT-X-BYTERANGE:"));
      let byteRange = null;
      let resolvedByteRangeTag = null;
      let hasUnresolvedImplicitByterange = false;
      if (brTag) {
        const brMatch = brTag.slice(17).trim().match(/^(\d+)(?:@(\d+))?$/);
        if (brMatch) {
          const brLen = Number(brMatch[1]);
          const isExplicit = brMatch[2] !== undefined;
          const brOffset = isExplicit
            ? Number(brMatch[2])
            : (prevSegmentByteRange && prevSegmentByteRange.uri === line ? prevSegmentByteRange.endOffset : null);
          if (brLen > 0 && brOffset !== null) {
            prevSegmentByteRange = { uri: line, endOffset: brOffset + brLen };
            byteRange = `${brLen}@${brOffset}`;
            if (!isExplicit) {
              resolvedByteRangeTag = `#EXT-X-BYTERANGE:${brLen}@${brOffset}`;
            }
          } else {
            prevSegmentByteRange = null;
            byteRange = `${brLen}@seg${segments.length}`;
            hasUnresolvedImplicitByterange = true;
          }
        } else {
          prevSegmentByteRange = null;
        }
      } else {
        prevSegmentByteRange = null;
      }

      segments.push({
        tags: cleanTags,
        uri: line,
        isAd,
        duration,
        pdtMs,
        byteRange,
        resolvedByteRangeTag,
        hasUnresolvedImplicitByterange
      });

      pendingTags = [];
      sawTrailingPrefetchInPending = false;
    }

    const hasRetainedLlhlsTrailingTag = pendingTags.some((t) => isLlhlsTrailingTag(t) && !lineContainsAdTag(t));
    const hasTrailingPartOrPrefetch =
      sawTrailingPrefetchInPending ||
      pendingTags.some((t) => t.startsWith("#EXT-X-TWITCH-PREFETCH:") || isLlhlsTrailingTag(t));
    for (let i = 0; i < pendingTags.length; i += 1) {
      const tag = pendingTags[i];
      if (isLlhlsTrailingTag(tag) && !lineContainsAdTag(tag)) {
        trailingTags.push(tag);
      } else if (isPlaylistTrailingMetadataTag(tag) && !lineContainsAdTag(tag)) {
        trailingTags.push(tag);
      } else if (
        hasTrailingPartOrPrefetch &&
        (tag.startsWith("#EXT-X-PROGRAM-DATE-TIME:") || tag === "#EXT-X-DISCONTINUITY")
      ) {
        if (!inAdRange && hasRetainedLlhlsTrailingTag) {
          trailingTags.push(tag);
        }
      } else if (!tag.startsWith("#EXT-X-TWITCH-PREFETCH:") && !lineContainsAdTag(tag)) {
        orphanedSegmentTags.push(tag);
      }
    }

    const adSegments = segments.reduce((count, seg) => count + (seg.isAd ? 1 : 0), 0);
    return {
      headers,
      segments,
      trailingTags,
      adRangeActiveAtEnd: inAdRange,
      trailingAdPartialCount: inAdRange
        ? trailingTags.filter((tag) => tag.startsWith("#EXT-X-PART:")).length
        : 0,
      orphanedSegmentTags,
      footers,
      mediaSequence,
      hasExplicitMediaSequence,
      discontinuitySequence,
      hasExplicitDiscontinuitySequence,
      targetDuration,
      hasInvalidTargetDuration,
      hasInvalidMediaSequence,
      hasInvalidDiscontinuitySequence,
      adTagLines,
      adSegments,
      adRangeIds
    };
  }

  function validateMediaPlaylist(manifest) {
    if (typeof manifest !== "string") {
      return { valid: false, reason: "not-a-string", segmentCount: 0 };
    }
    const firstNonEmptyLine = manifest.split(/\r?\n/).find((l) => l.trim().length > 0);
    const firstNonEmpty = firstNonEmptyLine ? firstNonEmptyLine.trim() : "";
    if (firstNonEmpty !== "#EXTM3U") {
      return { valid: false, reason: "missing-extm3u", segmentCount: 0 };
    }

    const parsed = parseMediaPlaylist(manifest);
    if (parsed.hasInvalidTargetDuration || parsed.targetDuration === null) {
      return { valid: false, reason: "invalid-target-duration", segmentCount: parsed.segments.length };
    }
    if (parsed.hasInvalidMediaSequence || parsed.hasInvalidDiscontinuitySequence) {
      return { valid: false, reason: "invalid-sequence-tag", segmentCount: parsed.segments.length };
    }
    if (parsed.orphanedSegmentTags.length > 0) {
      return { valid: false, reason: "orphaned-segment-tags", segmentCount: parsed.segments.length };
    }
    if (parsed.segments.length === 0) {
      return { valid: false, reason: "no-segments", segmentCount: 0 };
    }

    for (let i = 0; i < parsed.segments.length; i += 1) {
      const seg = parsed.segments[i];
      if (!seg.uri || seg.uri.startsWith("#")) {
        return { valid: false, reason: "invalid-segment-uri", segmentCount: parsed.segments.length };
      }
      const extinf = seg.tags.find((t) => t.startsWith("#EXTINF:"));
      if (!extinf) {
        return { valid: false, reason: "missing-extinf", segmentCount: parsed.segments.length };
      }
      const rawDur = extinf.slice(8).split(",")[0].trim();
      const dur = Number(rawDur);
      if (!/^\d+(?:\.\d+)?$/.test(rawDur) || !Number.isFinite(dur) || dur < 0) {
        return { valid: false, reason: "invalid-extinf-duration", segmentCount: parsed.segments.length };
      }
      const byterange = seg.tags.find((t) => t.startsWith("#EXT-X-BYTERANGE:"));
      if (byterange) {
        const brVal = byterange.slice(17).trim();
        if (!/^\d+(?:@\d+)?$/.test(brVal)) {
          return { valid: false, reason: "invalid-byterange", segmentCount: parsed.segments.length };
        }
      }
    }

    return { valid: true, reason: null, segmentCount: parsed.segments.length };
  }

  function markAdSegmentsAsGaps(manifest, options = {}) {
    const { parsedPrimary = null, primaryBaseUrl = null } = options;
    if (typeof manifest !== "string") return { ok: false, reason: "not-a-string" };
    const parsed = parsedPrimary || parseMediaPlaylist(manifest);
    if ((parsed.adSegments <= 0 && (parsed.trailingAdPartialCount || 0) <= 0) || parsed.segments.length === 0) {
      return { ok: false, reason: "no-classified-ad-segments" };
    }
    if (!validateMediaPlaylist(manifest).valid) {
      return { ok: false, reason: "invalid-primary-playlist" };
    }

    const headers = parsed.headers.slice();
    const versionIndex = headers.findIndex((line) => line.startsWith("#EXT-X-VERSION:"));
    if (versionIndex < 0) {
      const extm3uIndex = headers.findIndex((line) => line.trim() === "#EXTM3U");
      headers.splice(extm3uIndex >= 0 ? extm3uIndex + 1 : 0, 0, "#EXT-X-VERSION:6");
    } else {
      const version = Number(headers[versionIndex].slice("#EXT-X-VERSION:".length));
      if (!Number.isInteger(version) || version < 1) {
        return { ok: false, reason: "invalid-playlist-version" };
      }
      if (version < 6) headers[versionIndex] = "#EXT-X-VERSION:6";
    }

    const lines = headers.slice();
    let gapMarkedCount = 0;
    let gapMarkedPartCount = 0;
    for (let i = 0; i < parsed.segments.length; i += 1) {
      const segment = parsed.segments[i];
      const tags = segment.tags.map((tag) => {
        if (segment.isAd && tag.startsWith("#EXTINF:")) {
          const duration = tag.slice("#EXTINF:".length).split(",")[0].trim();
          return `#EXTINF:${duration},`;
        }
        if (segment.isAd && tag.startsWith("#EXT-X-PART:")) {
          gapMarkedPartCount += 1;
          return /(?:^|,)GAP=/i.test(tag)
            ? tag.replace(/(^|,)GAP=(?:YES|NO)(?=,|$)/i, "$1GAP=YES")
            : `${tag},GAP=YES`;
        }
        if (tag.startsWith("#EXT-X-MAP:") || tag.startsWith("#EXT-X-KEY:")) {
          return resolveTagUriAttribute(tag, primaryBaseUrl);
        }
        return tag;
      });
      if (segment.isAd) {
        if (!tags.includes("#EXT-X-GAP")) tags.push("#EXT-X-GAP");
        gapMarkedCount += 1;
      }
      lines.push(...tags, segment.uri);
    }

    for (let i = 0; i < parsed.trailingTags.length; i += 1) {
      const tag = parsed.trailingTags[i];
      if (parsed.adRangeActiveAtEnd && tag.startsWith("#EXT-X-PRELOAD-HINT:") && /(?:^|[:,])TYPE=PART(?:,|$)/i.test(tag)) {
        continue;
      }
      if (parsed.adRangeActiveAtEnd && tag.startsWith("#EXT-X-PART:")) {
        const gapPart = /(?:^|,)GAP=/i.test(tag)
          ? tag.replace(/(^|,)GAP=(?:YES|NO)(?=,|$)/i, "$1GAP=YES")
          : `${tag},GAP=YES`;
        lines.push(gapPart);
        gapMarkedPartCount += 1;
        continue;
      }
      lines.push(tag);
    }

    lines.push(...parsed.footers);
    const gapManifest = `${lines.join("\n")}\n`;
    const validation = validateMediaPlaylist(gapManifest);
    if (!validation.valid || validation.segmentCount !== parsed.segments.length) {
      return { ok: false, reason: "gap-playlist-validation-failed" };
    }
    return {
      ok: true,
      manifest: gapManifest,
      gapMarkedCount,
      gapMarkedPartCount,
      reason: "known-ad-segments-marked-as-gaps"
    };
  }

  function extractLastCleanSegment(manifest) {
    const parsed = parseMediaPlaylist(manifest);
    for (let i = parsed.segments.length - 1; i >= 0; i -= 1) {
      const seg = parsed.segments[i];
      if (!seg.isAd) {
        return { tags: seg.tags.slice(), uri: seg.uri, sn: parsed.mediaSequence + i };
      }
    }
    return null;
  }

  function buildCleanBackupPlaylist(primary, backup) {
    const backupSegments = backup.segments.filter((seg) => !seg.isAd);
    const cleanHeaders = backup.headers.filter((line) => !lineContainsAdTag(line));
    if (!cleanHeaders.some((line) => line.startsWith("#EXT-X-TARGETDURATION:"))) {
      cleanHeaders.push("#EXT-X-TARGETDURATION:2");
    }
    const backupLines = cleanHeaders.slice();
    for (let i = 0; i < backupSegments.length; i += 1) {
      const seg = backupSegments[i];
      backupLines.push(...seg.tags, seg.uri);
    }
    backupLines.push(...backup.trailingTags, ...backup.footers);
    return {
      manifest: `${backupLines.join("\n")}\n`,
      usedSafeFallback: false,
      fallbackReason: null,
      stats: {
        totalSegments: primary.segments.length,
        adSegmentsBefore: primary.adSegments,
        liveSegmentsBefore: primary.segments.length - primary.adSegments,
        swappedCount: backupSegments.length,
        strippedCount: Math.max(0, primary.segments.length - backupSegments.length),
        remainingSegments: backupSegments.length
      }
    };
  }

  function rewriteMediaPlaylist(manifest, options = {}) {
    const {
      backupManifest = null,
      strictMode = true,
      primaryBaseUrl = null,
      parsedPrimary = null
    } = options;
    const primary = parsedPrimary || parseMediaPlaylist(manifest);
    const backup = backupManifest ? parseMediaPlaylist(backupManifest) : null;
    const backupSegments = backup ? backup.segments.filter((seg) => !seg.isAd) : [];
    const liveSegmentsBefore = primary.segments.length - primary.adSegments;

    // Preserve the full clean backup playlist with its own headers and MEDIA-SEQUENCE
    // so hls.js never throws a media sequence mismatch on ad-only primary playlists (e.g. 0 vs 9014).
    if (liveSegmentsBefore === 0 && backup && backupSegments.length > 0) {
      return buildCleanBackupPlaylist(primary, backup);
    }

    if (primary.segments.length === 0 || primary.adSegments === 0 || !strictMode) {
      return {
        manifest,
        usedSafeFallback: false,
        fallbackReason: null,
        stats: {
          totalSegments: primary.segments.length,
          adSegmentsBefore: primary.adSegments,
          liveSegmentsBefore,
          swappedCount: 0,
          strippedCount: 0,
          remainingSegments: primary.segments.length
        }
      };
    }

    if (liveSegmentsBefore === 0) {
      return {
        manifest,
        usedSafeFallback: true,
        fallbackReason: "empty-strict-playlist-prevented",
        stats: {
          totalSegments: primary.segments.length,
          adSegmentsBefore: primary.adSegments,
          liveSegmentsBefore: 0,
          swappedCount: 0,
          strippedCount: 0,
          remainingSegments: primary.segments.length
        }
      };
    }

    let headerMapTag = null;
    let headerKeyTag = null;
    for (let i = 0; i < primary.headers.length; i += 1) {
      const h = primary.headers[i];
      if (h.startsWith("#EXT-X-MAP:")) {
        headerMapTag = resolveTagUriAttribute(h, primaryBaseUrl);
      } else if (h.startsWith("#EXT-X-KEY:")) {
        const m = h.match(/METHOD=([^,\s]+)/i);
        headerKeyTag = m && m[1].toUpperCase() === "NONE"
          ? null
          : resolveTagUriAttribute(h, primaryBaseUrl);
      }
    }

    let currentMapTag = headerMapTag;
    let currentKeyTag = headerKeyTag;
    let carriedMapTag = null;
    let carriedKeyTag = null;
    let carriedKeyReset = false;
    let seenKeptLive = false;
    let strippedMiddleSegment = false;
    let leadingStripped = 0;
    let leadingDiscontinuitiesStripped = 0;
    let strippedCount = 0;
    const outputSegments = [];

    for (let i = 0; i < primary.segments.length; i += 1) {
      const segment = primary.segments[i];
      let segHadMap = false;
      let segHadKey = false;
      for (let j = 0; j < segment.tags.length; j += 1) {
        const t = segment.tags[j];
        if (t.startsWith("#EXT-X-MAP:")) {
          currentMapTag = resolveTagUriAttribute(t, primaryBaseUrl);
          segHadMap = true;
        } else if (t.startsWith("#EXT-X-KEY:")) {
          const km = t.match(/METHOD=([^,\s]+)/i);
          const prevKey = currentKeyTag;
          currentKeyTag = km && km[1].toUpperCase() === "NONE"
            ? null
            : resolveTagUriAttribute(t, primaryBaseUrl);
          segHadKey = true;
          if (segment.isAd && !seenKeptLive) {
            carriedKeyTag = currentKeyTag;
            carriedKeyReset = currentKeyTag === null && (prevKey !== null || headerKeyTag !== null);
          }
        }
      }

      if (segment.isAd) {
        strippedCount += 1;
        if (!seenKeptLive) {
          leadingStripped += 1;
          if (segment.tags.includes("#EXT-X-DISCONTINUITY")) {
            leadingDiscontinuitiesStripped += 1;
          }
          if (segHadMap) carriedMapTag = currentMapTag;
          if (!segHadKey && carriedKeyTag === null && currentKeyTag !== null) {
            carriedKeyTag = currentKeyTag;
          }
        } else {
          strippedMiddleSegment = true;
        }
        continue;
      }

      if (strippedMiddleSegment) {
        return {
          manifest,
          usedSafeFallback: true,
          fallbackReason: "middle-segment-sequence-shift-prevented",
          stats: {
            totalSegments: primary.segments.length,
            adSegmentsBefore: primary.adSegments,
            liveSegmentsBefore,
            swappedCount: 0,
            strippedCount: 0,
            remainingSegments: primary.segments.length
          }
        };
      }

      const outTags = segment.tags.slice();
      if (!seenKeptLive) {
        if (leadingStripped > 0) {
          if (segment.hasUnresolvedImplicitByterange) {
            return {
              manifest,
              usedSafeFallback: true,
              fallbackReason: "unresolved-implicit-byterange",
              stats: {
                totalSegments: primary.segments.length,
                adSegmentsBefore: primary.adSegments,
                liveSegmentsBefore,
                swappedCount: 0,
                strippedCount: 0,
                remainingSegments: primary.segments.length
              }
            };
          }
          if (segment.resolvedByteRangeTag) {
            const brIdx = outTags.findIndex((t) => t.startsWith("#EXT-X-BYTERANGE:"));
            if (brIdx !== -1) {
              outTags[brIdx] = segment.resolvedByteRangeTag;
            }
          }
        }
        if (carriedMapTag && !outTags.some((t) => t.startsWith("#EXT-X-MAP:"))) {
          outTags.unshift(carriedMapTag);
        }
        if (carriedKeyTag && !outTags.some((t) => t.startsWith("#EXT-X-KEY:"))) {
          outTags.unshift(carriedKeyTag);
        } else if (carriedKeyReset && !outTags.some((t) => t.startsWith("#EXT-X-KEY:"))) {
          outTags.unshift("#EXT-X-KEY:METHOD=NONE");
        }
        carriedMapTag = null;
        carriedKeyTag = null;
        carriedKeyReset = false;
      }
      seenKeptLive = true;
      outputSegments.push({ ...segment, tags: outTags });
    }

    if (outputSegments.length === 0) {
      return {
        manifest,
        usedSafeFallback: true,
        fallbackReason: "empty-strict-playlist-prevented",
        stats: {
          totalSegments: primary.segments.length,
          adSegmentsBefore: primary.adSegments,
          liveSegmentsBefore,
          swappedCount: 0,
          strippedCount: 0,
          remainingSegments: primary.segments.length
        }
      };
    }

    const currentOutputFirstSeq = primary.mediaSequence + leadingStripped;
    const finalHeaders = primary.headers
      .filter((line) => {
        if (line.startsWith("#EXT-X-TWITCH-PREFETCH:") && lineContainsAdTag(line)) {
          return false;
        }
        return !lineContainsAdTag(line);
      })
      .map((line) => {
        if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) {
          return `#EXT-X-MEDIA-SEQUENCE:${currentOutputFirstSeq}`;
        }
        if (line.startsWith("#EXT-X-DISCONTINUITY-SEQUENCE:")) {
          return `#EXT-X-DISCONTINUITY-SEQUENCE:${primary.discontinuitySequence + leadingDiscontinuitiesStripped}`;
        }
        return line;
      });

    if (leadingDiscontinuitiesStripped > 0 && !primary.hasExplicitDiscontinuitySequence) {
      const seqIdx = finalHeaders.findIndex((l) => l.startsWith("#EXT-X-MEDIA-SEQUENCE:"));
      const discLine = `#EXT-X-DISCONTINUITY-SEQUENCE:${primary.discontinuitySequence + leadingDiscontinuitiesStripped}`;
      if (seqIdx !== -1) {
        finalHeaders.splice(seqIdx + 1, 0, discLine);
      } else {
        finalHeaders.push(discLine);
      }
    }

    if (leadingStripped > 0 && !primary.hasExplicitMediaSequence) {
      const targetIdx = finalHeaders.findIndex((l) => l.startsWith("#EXT-X-TARGETDURATION:"));
      const seqLine = `#EXT-X-MEDIA-SEQUENCE:${currentOutputFirstSeq}`;
      if (targetIdx !== -1) {
        finalHeaders.splice(targetIdx + 1, 0, seqLine);
      } else {
        finalHeaders.push(seqLine);
      }
    }

    const lines = finalHeaders.slice();
    for (let i = 0; i < outputSegments.length; i += 1) {
      const seg = outputSegments[i];
      lines.push(...seg.tags, seg.uri);
    }
    lines.push(...primary.trailingTags, ...primary.footers);

    const candidateManifest = `${lines.join("\n")}\n`;
    if (!validateMediaPlaylist(candidateManifest).valid) {
      return {
        manifest,
        usedSafeFallback: true,
        fallbackReason: "invalid-modified-playlist-prevented",
        stats: {
          totalSegments: primary.segments.length,
          adSegmentsBefore: primary.adSegments,
          liveSegmentsBefore,
          swappedCount: 0,
          strippedCount: 0,
          remainingSegments: primary.segments.length
        }
      };
    }

    return {
      manifest: candidateManifest,
      usedSafeFallback: false,
      fallbackReason: null,
      stats: {
        totalSegments: primary.segments.length,
        adSegmentsBefore: primary.adSegments,
        liveSegmentsBefore,
        swappedCount: 0,
        strippedCount,
        remainingSegments: outputSegments.length
      }
    };
  }

  function readUint32BE(bytes, offset) {
    return (
      (bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]
    ) >>> 0;
  }

  function readInt32BE(bytes, offset) {
    return (
      (bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]
    );
  }

  function readAscii4(bytes, offset) {
    return String.fromCharCode(
      bytes[offset],
      bytes[offset + 1],
      bytes[offset + 2],
      bytes[offset + 3]
    );
  }

  function decodePesTimestamp(bytes, offset, expectedTopNibble = null) {
    const b0 = bytes[offset];
    const topNibble = (b0 >> 4) & 0x0f;
    if (expectedTopNibble !== null) {
      if (topNibble !== expectedTopNibble) return null;
    } else if (topNibble !== 0x02 && topNibble !== 0x03 && topNibble !== 0x01) {
      return null;
    }
    if ((b0 & 0x01) !== 1 || (bytes[offset + 2] & 0x01) !== 1 || (bytes[offset + 4] & 0x01) !== 1) {
      return null;
    }
    const value =
      ((b0 & 0x0e) * 536870912) +
      (bytes[offset + 1] * 4194304) +
      ((bytes[offset + 2] & 0xfe) * 16384) +
      (bytes[offset + 3] * 128) +
      ((bytes[offset + 4] & 0xfe) >> 1);
    if (!Number.isFinite(value) || value < 0) return null;
    return value / MPEG_PTS_CLOCK_HZ;
  }

  function computeMpegTsTimestampDeltaSeconds(aSec, bSec) {
    if (!Number.isFinite(aSec) || !Number.isFinite(bSec) || aSec < 0 || bSec < 0) {
      return { deltaSeconds: NaN, wrapped: false };
    }
    const raw = Math.abs(aSec - bSec) % MPEG_TS_WRAP_SECONDS;
    const wrappedDelta = MPEG_TS_WRAP_SECONDS - raw;
    if (wrappedDelta < raw) {
      return { deltaSeconds: wrappedDelta, wrapped: true };
    }
    return { deltaSeconds: raw, wrapped: false };
  }

  function extractMp4TrackInfo(initBytes) {
    const bytes = initBytes instanceof Uint8Array
      ? initBytes
      : (initBytes instanceof ArrayBuffer ? new Uint8Array(initBytes) : null);
    if (!bytes || bytes.length < 24) {
      return { tracks: [], videoTimescale: null, audioTimescale: null, firstTimescale: null };
    }

    const tracks = [];
    const parseTrak = (start, end) => {
      let trackId = null;
      let handlerType = null;
      let timescale = null;
      const walkTrak = (s, e) => {
        let off = s;
        while (off + 8 <= e) {
          let size = readUint32BE(bytes, off);
          const type = readAscii4(bytes, off + 4);
          let headerSize = 8;
          if (size === 1) {
            if (off + 16 > e) break;
            size = readUint32BE(bytes, off + 8) * 4294967296 + readUint32BE(bytes, off + 12);
            headerSize = 16;
          } else if (size === 0) {
            size = e - off;
          }
          if (size < headerSize || off + size > e) break;
          const body = off + headerSize;
          const boxEnd = off + size;
          if (type === "tkhd" && body + 20 <= boxEnd) {
            const version = bytes[body];
            const idOff = version === 1 ? body + 20 : body + 12;
            if (idOff + 4 <= boxEnd) trackId = readUint32BE(bytes, idOff);
          } else if (type === "mdia") {
            walkTrak(body, boxEnd);
          } else if (type === "hdlr" && body + 12 <= boxEnd) {
            handlerType = readAscii4(bytes, body + 8);
          } else if (type === "mdhd" && body + 16 <= boxEnd) {
            const version = bytes[body];
            const tsOff = version === 1 ? body + 20 : body + 12;
            if (tsOff + 4 <= boxEnd) {
              const val = readUint32BE(bytes, tsOff);
              if (val > 0) timescale = val;
            }
          }
          off = boxEnd;
        }
      };
      walkTrak(start, end);
      if (timescale !== null) {
        tracks.push({ trackId, handlerType, timescale });
      }
    };

    const walkMoov = (start, end) => {
      let off = start;
      while (off + 8 <= end) {
        let size = readUint32BE(bytes, off);
        const type = readAscii4(bytes, off + 4);
        let headerSize = 8;
        if (size === 1) {
          if (off + 16 > end) break;
          size = readUint32BE(bytes, off + 8) * 4294967296 + readUint32BE(bytes, off + 12);
          headerSize = 16;
        } else if (size === 0) {
          size = end - off;
        }
        if (size < headerSize || off + size > end) break;
        const body = off + headerSize;
        const boxEnd = off + size;
        if (type === "moov") walkMoov(body, boxEnd);
        else if (type === "trak") parseTrak(body, boxEnd);
        off = boxEnd;
      }
    };
    walkMoov(0, bytes.length);

    const videoTrack = tracks.find((t) => t.handlerType === "vide") || null;
    const audioTrack = tracks.find((t) => t.handlerType === "soun") || null;
    return {
      tracks,
      videoTimescale: videoTrack ? videoTrack.timescale : null,
      audioTimescale: audioTrack ? audioTrack.timescale : null,
      firstTimescale: tracks[0] ? tracks[0].timescale : null
    };
  }

  function extractMediaTimestamps(inputBytes, containerExt = "ts", options = {}) {
    const { trackInfo = null, timescale = null } = options;
    const bytes = inputBytes instanceof Uint8Array
      ? inputBytes
      : (inputBytes instanceof ArrayBuffer ? new Uint8Array(inputBytes) : null);
    const empty = {
      container: String(containerExt || "").toLowerCase().replace(/^\./, "") || null,
      videoPtsSeconds: null,
      videoDtsSeconds: null,
      audioPtsSeconds: null,
      firstPtsSeconds: null,
      decodeTimeSeconds: null,
      compositionOffsetSeconds: null
    };
    if (!bytes || bytes.length < 16) return empty;
    const ext = empty.container || (bytes[0] === TS_SYNC_BYTE ? "ts" : "");

    if (ext === "ts") {
      let startOffset = -1;
      const scanLimit = Math.min(bytes.length - TS_PACKET_SIZE, TS_PACKET_SIZE * 2);
      for (let i = 0; i <= scanLimit; i += 1) {
        if (bytes[i] !== TS_SYNC_BYTE) continue;
        if (i + TS_PACKET_SIZE < bytes.length && bytes[i + TS_PACKET_SIZE] !== TS_SYNC_BYTE) continue;
        startOffset = i;
        break;
      }
      if (startOffset < 0) return empty;

      let videoPts = null;
      let videoDts = null;
      let audioPts = null;
      let firstPts = null;
      for (let off = startOffset; off + TS_PACKET_SIZE <= bytes.length; off += TS_PACKET_SIZE) {
        if (bytes[off] !== TS_SYNC_BYTE) break;
        const pusi = (bytes[off + 1] & 0x40) !== 0;
        if (!pusi) continue;
        const afc = (bytes[off + 3] >> 4) & 0x03;
        if (afc === 0 || afc === 2) continue;
        let pos = off + 4;
        if (afc === 3) pos += 1 + bytes[pos];
        if (pos + 14 > off + TS_PACKET_SIZE) continue;
        if (bytes[pos] !== 0x00 || bytes[pos + 1] !== 0x00 || bytes[pos + 2] !== 0x01) continue;
        const streamId = bytes[pos + 3];
        const isVideo = streamId >= 0xe0 && streamId <= 0xef;
        const isAudio = streamId >= 0xc0 && streamId <= 0xdf;
        if (!isVideo && !isAudio) continue;
        const ptsDtsFlags = (bytes[pos + 7] >> 6) & 0x03;
        if (ptsDtsFlags !== 0x02 && ptsDtsFlags !== 0x03) continue;
        const p = pos + 9;
        if (p + 5 > off + TS_PACKET_SIZE) continue;
        const pts = decodePesTimestamp(bytes, p, ptsDtsFlags);
        if (pts === null) continue;
        let dts = pts;
        if (ptsDtsFlags === 0x03 && p + 10 <= off + TS_PACKET_SIZE) {
          const parsedDts = decodePesTimestamp(bytes, p + 5, 0x01);
          if (parsedDts !== null) dts = parsedDts;
        }
        if (firstPts === null) firstPts = pts;
        if (isVideo && videoPts === null) {
          videoPts = pts;
          videoDts = dts;
        } else if (isAudio && audioPts === null) {
          audioPts = pts;
        }
        if (videoPts !== null && audioPts !== null) break;
      }
      return {
        container: "ts",
        videoPtsSeconds: videoPts,
        videoDtsSeconds: videoDts,
        audioPtsSeconds: audioPts,
        firstPtsSeconds: firstPts,
        decodeTimeSeconds: videoDts,
        compositionOffsetSeconds: videoPts !== null && videoDts !== null ? videoPts - videoDts : null
      };
    }

    if (ext === "m4s" || ext === "mp4" || ext === "fmp4") {
      const explicitTs = Number(timescale);
      const hasTrackInfo = Boolean(trackInfo && Array.isArray(trackInfo.tracks) && trackInfo.tracks.length > 0);
      if (!hasTrackInfo && (!Number.isFinite(explicitTs) || explicitTs <= 0)) {
        return empty;
      }
      let videoPts = null;
      let videoDts = null;
      let audioPts = null;
      let firstPts = null;
      let firstDecode = null;
      let firstCto = null;

      const parseTraf = (start, end) => {
        let trackId = null;
        let decodeTime = null;
        let cto = null;
        let off = start;
        while (off + 8 <= end) {
          let size = readUint32BE(bytes, off);
          const type = readAscii4(bytes, off + 4);
          let headerSize = 8;
          if (size === 1) {
            if (off + 16 > end) break;
            size = readUint32BE(bytes, off + 8) * 4294967296 + readUint32BE(bytes, off + 12);
            headerSize = 16;
          } else if (size === 0) {
            size = end - off;
          }
          if (size < headerSize || off + size > end) break;
          const body = off + headerSize;
          const boxEnd = off + size;
          if (type === "tfhd" && body + 8 <= boxEnd) {
            trackId = readUint32BE(bytes, body + 4);
          } else if (type === "tfdt" && body + 8 <= boxEnd) {
            const version = bytes[body];
            if (version === 0) decodeTime = readUint32BE(bytes, body + 4);
            else if (version === 1 && body + 12 <= boxEnd) {
              decodeTime = readUint32BE(bytes, body + 4) * 4294967296 + readUint32BE(bytes, body + 8);
            }
          } else if (type === "trun" && body + 12 <= boxEnd) {
            const version = bytes[body];
            const flags = ((bytes[body + 1] << 16) | (bytes[body + 2] << 8) | bytes[body + 3]) >>> 0;
            const sampleCount = readUint32BE(bytes, body + 4);
            if (sampleCount > 0 && (flags & 0x0800) !== 0) {
              let cursor = body + 8;
              if ((flags & 0x0001) !== 0) cursor += 4;
              if ((flags & 0x0004) !== 0) cursor += 4;
              if ((flags & 0x0100) !== 0) cursor += 4;
              if ((flags & 0x0200) !== 0) cursor += 4;
              if ((flags & 0x0400) !== 0) cursor += 4;
              if (cursor + 4 <= boxEnd) {
                cto = version === 1 ? readInt32BE(bytes, cursor) : readUint32BE(bytes, cursor);
              }
            }
          }
          off = boxEnd;
        }
        if (decodeTime === null || !Number.isFinite(decodeTime) || decodeTime < 0) return;
        const matchedTrack = hasTrackInfo
          ? (trackInfo.tracks.find((t) => trackId !== null && t.trackId === trackId) || null)
          : null;
        const ts = matchedTrack
          ? matchedTrack.timescale
          : (Number.isFinite(explicitTs) && explicitTs > 0 ? explicitTs : null);
        if (!ts || ts <= 0) return;
        const dtsSec = decodeTime / ts;
        const ctoSec = cto !== null ? cto / ts : 0;
        const ptsSec = dtsSec + ctoSec;
        if (firstPts === null) {
          firstPts = ptsSec;
          firstDecode = dtsSec;
          firstCto = cto !== null ? ctoSec : null;
        }
        if (matchedTrack && matchedTrack.handlerType === "vide" && videoPts === null) {
          videoPts = ptsSec;
          videoDts = dtsSec;
        } else if (matchedTrack && matchedTrack.handlerType === "soun" && audioPts === null) {
          audioPts = ptsSec;
        } else if (!matchedTrack && videoPts === null) {
          videoPts = ptsSec;
          videoDts = dtsSec;
        }
      };

      const walk = (start, end) => {
        let off = start;
        while (off + 8 <= end) {
          let size = readUint32BE(bytes, off);
          const type = readAscii4(bytes, off + 4);
          let headerSize = 8;
          if (size === 1) {
            if (off + 16 > end) break;
            size = readUint32BE(bytes, off + 8) * 4294967296 + readUint32BE(bytes, off + 12);
            headerSize = 16;
          } else if (size === 0) {
            size = end - off;
          }
          if (size < headerSize || off + size > end) break;
          const body = off + headerSize;
          const boxEnd = off + size;
          if (type === "moof") walk(body, boxEnd);
          else if (type === "traf") parseTraf(body, boxEnd);
          off = boxEnd;
        }
      };
      walk(0, bytes.length);
      return {
        container: ext,
        videoPtsSeconds: videoPts,
        videoDtsSeconds: videoDts,
        audioPtsSeconds: audioPts,
        firstPtsSeconds: firstPts,
        decodeTimeSeconds: firstDecode,
        compositionOffsetSeconds: firstCto
      };
    }

    return empty;
  }

  function extractFirstMediaTimestampSeconds(inputBytes, containerExt = "ts", options = {}) {
    const res = extractMediaTimestamps(inputBytes, containerExt, options);
    return res.videoPtsSeconds !== null
      ? res.videoPtsSeconds
      : (res.firstPtsSeconds !== null ? res.firstPtsSeconds : res.audioPtsSeconds);
  }

  function extractMp4Timescale(initBytes) {
    const info = extractMp4TrackInfo(initBytes);
    return info.videoTimescale !== null ? info.videoTimescale : info.firstTimescale;
  }

  function extractMapInfo(mapTag, baseUrl) {
    if (!mapTag) return null;
    const uriMatch = mapTag.match(/URI="([^"]+)"/i);
    const brMatch = mapTag.match(/BYTERANGE="([^"]+)"/i);
    const rawUri = uriMatch ? uriMatch[1] : "";
    const resolvedUri = rawUri && baseUrl ? resolveAbsoluteUri(rawUri, baseUrl) : rawUri;
    return {
      uri: resolvedUri,
      byteRange: brMatch ? brMatch[1] : null,
      containerExt: resolvedUri ? getSegmentContainerExt(resolvedUri) : ""
    };
  }

  function areMapUrisEquivalent(primaryUri, cleanUri) {
    if (!primaryUri || !cleanUri) return false;
    if (primaryUri === cleanUri) return true;
    try {
      const pUrl = new URL(primaryUri);
      const cUrl = new URL(cleanUri);
      if (pUrl.origin === cUrl.origin && pUrl.pathname === cUrl.pathname) return true;
      const isTwitchMediaHost = (host) => /(?:^|\.)ttvnw\.net$/i.test(host);
      if (isTwitchMediaHost(pUrl.hostname) && isTwitchMediaHost(cUrl.hostname)) {
        const pBase = pUrl.pathname.split("/").filter(Boolean).pop() || "";
        const cBase = cUrl.pathname.split("/").filter(Boolean).pop() || "";
        if (pBase && pBase === cBase && /\.(mp4|m4s|fmp4|cmfv|cmfa)$/i.test(pBase)) {
          return true;
        }
      }
    } catch {
      return false;
    }
    return false;
  }

  function extractKeyInfo(keyTag, baseUrl) {
    if (!keyTag) {
      return { method: "NONE", keyFormat: "identity", keyFormatVersions: "1", iv: null, uri: null };
    }
    const methodMatch = keyTag.match(/METHOD=([A-Z0-9-]+)/i);
    const formatMatch = keyTag.match(/KEYFORMAT="([^"]+)"/i);
    const versionsMatch = keyTag.match(/KEYFORMATVERSIONS="([^"]+)"/i);
    const ivMatch = keyTag.match(/\bIV=(0x[0-9a-f]+)/i);
    const uriMatch = keyTag.match(/\bURI="([^"]+)"/i);
    const rawUri = uriMatch ? uriMatch[1] : null;
    return {
      method: methodMatch ? methodMatch[1].toUpperCase() : "NONE",
      keyFormat: formatMatch ? formatMatch[1].toLowerCase() : "identity",
      keyFormatVersions: versionsMatch ? versionsMatch[1] : "1",
      iv: ivMatch ? ivMatch[1].toLowerCase() : null,
      uri: rawUri && baseUrl ? resolveAbsoluteUri(rawUri, baseUrl) : rawUri
    };
  }

  function getEffectiveSegmentTag(parsed, index, prefix) {
    const headerList = parsed && Array.isArray(parsed.headers) ? parsed.headers : [];
    let value = headerList.find((tag) => tag.startsWith(prefix)) || null;
    const segments = parsed && Array.isArray(parsed.segments) ? parsed.segments : [];
    for (let cursor = 0; cursor <= index; cursor += 1) {
      const seg = segments[cursor];
      const tag = seg && Array.isArray(seg.tags) ? seg.tags.find((item) => item.startsWith(prefix)) : null;
      if (tag) value = tag;
    }
    return value;
  }

  function getSegmentProgramDateTime(segment, segments, index) {
    if (segment && Number.isFinite(segment.pdtMs)) return segment.pdtMs;
    for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
      const previous = segments[cursor];
      if (!previous || !Number.isFinite(previous.pdtMs)) continue;
      let derived = previous.pdtMs;
      for (let next = cursor; next < index; next += 1) {
        const duration = Number(segments[next] && segments[next].duration);
        if (!Number.isFinite(duration) || duration <= 0) return null;
        derived += duration * 1000;
      }
      return derived;
    }
    return null;
  }

  function cleanPlaylistHasConsistentMediaFormat(parsedClean, targetUri) {
    if (!parsedClean || !Array.isArray(parsedClean.segments) || parsedClean.segments.length === 0) return false;
    const first = parsedClean.segments[0];
    const firstExt = first && first.uri ? getSegmentContainerExt(resolveAbsoluteUri(first.uri, targetUri)) : "";
    const firstMapTag = getEffectiveSegmentTag(parsedClean, 0, "#EXT-X-MAP:");
    const firstMap = firstMapTag ? extractMapInfo(firstMapTag, targetUri) : null;
    const firstKey = extractKeyInfo(getEffectiveSegmentTag(parsedClean, 0, "#EXT-X-KEY:"), targetUri);
    for (let index = 0; index < parsedClean.segments.length; index += 1) {
      const segment = parsedClean.segments[index];
      if (!segment || !segment.uri || !Number.isFinite(segment.duration) || segment.duration <= 0 || segment.hasUnresolvedImplicitByterange) {
        return false;
      }
      const ext = getSegmentContainerExt(resolveAbsoluteUri(segment.uri, targetUri));
      if (Boolean(firstExt) !== Boolean(ext) || (firstExt && ext !== firstExt)) return false;
      const mapTag = getEffectiveSegmentTag(parsedClean, index, "#EXT-X-MAP:");
      if (Boolean(mapTag) !== Boolean(firstMapTag)) return false;
      if (mapTag) {
        const map = extractMapInfo(mapTag, targetUri);
        if (!map || !map.uri || map.uri !== (firstMap && firstMap.uri) || map.byteRange !== (firstMap && firstMap.byteRange)) {
          return false;
        }
      }
      const key = extractKeyInfo(getEffectiveSegmentTag(parsedClean, index, "#EXT-X-KEY:"), targetUri);
      if (
        key.method !== firstKey.method ||
        key.keyFormat !== firstKey.keyFormat ||
        key.keyFormatVersions !== firstKey.keyFormatVersions ||
        key.iv !== firstKey.iv ||
        key.uri !== firstKey.uri
      ) {
        return false;
      }
    }
    return true;
  }

  function hasAlignedLiveTimeline(parsedPrimary, parsedClean, targetUri, options = {}) {
    const { includeAllAdPrimaryAnchors = false, primaryBaseUrl = "", diagnostics = null } = options;
    if (
      !parsedPrimary.hasExplicitMediaSequence ||
      !parsedClean.hasExplicitMediaSequence ||
      parsedPrimary.hasInvalidMediaSequence ||
      parsedClean.hasInvalidMediaSequence ||
      parsedPrimary.hasInvalidDiscontinuitySequence ||
      parsedClean.hasInvalidDiscontinuitySequence
    ) {
      if (diagnostics) diagnostics.reason = "missing-or-invalid-sequence-metadata";
      return false;
    }

    const primaryAnchors = parsedPrimary.segments
      .map((segment, index) => ({
        segment,
        index,
        discontinuityCount: parsedPrimary.segments.slice(0, index + 1)
          .reduce((count, item) => count + (item.tags && item.tags.includes("#EXT-X-DISCONTINUITY") ? 1 : 0), 0),
        pdtMs: getSegmentProgramDateTime(segment, parsedPrimary.segments, index)
      }))
      .filter(({ segment, pdtMs }) => (!segment.isAd || includeAllAdPrimaryAnchors) && Number.isFinite(pdtMs));

    const cleanAnchors = parsedClean.segments
      .map((segment, index) => ({
        segment,
        index,
        discontinuityCount: parsedClean.segments.slice(0, index + 1)
          .reduce((count, item) => count + (item.tags && item.tags.includes("#EXT-X-DISCONTINUITY") ? 1 : 0), 0),
        pdtMs: getSegmentProgramDateTime(segment, parsedClean.segments, index)
      }))
      .filter(({ segment, pdtMs }) => !segment.isAd && Number.isFinite(pdtMs));

    if (diagnostics) {
      diagnostics.primaryAnchorCount = primaryAnchors.length;
      diagnostics.cleanAnchorCount = cleanAnchors.length;
      diagnostics.rejectedChecks = [];
    }
    if (primaryAnchors.length < 2 || cleanAnchors.length < 2) {
      if (diagnostics) diagnostics.reason = "fewer-than-two-pdt-anchors";
      return false;
    }

    const maxSkewMs = 1000;
    const rejectedChecks = new Set();
    let firstPair = null;

    for (let p = 0; p < primaryAnchors.length - 1; p += 1) {
      for (let c = 0; c < cleanAnchors.length - 1; c += 1) {
        const firstPrimary = primaryAnchors[p];
        const secondPrimary = primaryAnchors[p + 1];
        const firstClean = cleanAnchors[c];
        const secondClean = cleanAnchors[c + 1];
        const firstSequenceOffset = (parsedPrimary.mediaSequence + firstPrimary.index) - (parsedClean.mediaSequence + firstClean.index);
        const secondSequenceOffset = (parsedPrimary.mediaSequence + secondPrimary.index) - (parsedClean.mediaSequence + secondClean.index);
        const firstDiscontinuityOffset = (parsedPrimary.discontinuitySequence + firstPrimary.discontinuityCount) -
          (parsedClean.discontinuitySequence + firstClean.discontinuityCount);
        const secondDiscontinuityOffset = (parsedPrimary.discontinuitySequence + secondPrimary.discontinuityCount) -
          (parsedClean.discontinuitySequence + secondClean.discontinuityCount);

        const pair = {
          primaryIndices: [firstPrimary.index, secondPrimary.index],
          cleanIndices: [firstClean.index, secondClean.index],
          mediaSequenceOffsets: [firstSequenceOffset, secondSequenceOffset],
          discontinuitySequenceOffsets: [firstDiscontinuityOffset, secondDiscontinuityOffset],
          pdtSkewsMs: [firstPrimary.pdtMs - firstClean.pdtMs, secondPrimary.pdtMs - secondClean.pdtMs],
          durationDeltasSeconds: [firstPrimary.segment.duration - firstClean.segment.duration, secondPrimary.segment.duration - secondClean.segment.duration]
        };
        if (!firstPair) firstPair = pair;

        if (firstSequenceOffset !== secondSequenceOffset) {
          rejectedChecks.add("media-sequence-offset-changes-between-anchors");
          continue;
        }
        if (firstDiscontinuityOffset !== secondDiscontinuityOffset) {
          rejectedChecks.add("discontinuity-sequence-offset-changes-between-anchors");
          continue;
        }
        if (Math.abs(firstPrimary.pdtMs - firstClean.pdtMs) > maxSkewMs || Math.abs(secondPrimary.pdtMs - secondClean.pdtMs) > maxSkewMs) {
          rejectedChecks.add("pdt-anchor-skew-exceeds-1000ms");
          continue;
        }
        if (Math.abs(firstPrimary.segment.duration - firstClean.segment.duration) > 0.05 || Math.abs(secondPrimary.segment.duration - secondClean.segment.duration) > 0.05) {
          rejectedChecks.add("anchor-segment-duration-diff-exceeds-50ms");
          continue;
        }

        let compatible = true;
        let reason = null;
        const pairs = [[firstPrimary, firstClean], [secondPrimary, secondClean]];
        for (let k = 0; k < pairs.length; k += 1) {
          const [primaryAnchor, cleanAnchor] = pairs[k];
          const primaryMapTag = getEffectiveSegmentTag(parsedPrimary, primaryAnchor.index, "#EXT-X-MAP:");
          const cleanMapTag = getEffectiveSegmentTag(parsedClean, cleanAnchor.index, "#EXT-X-MAP:");
          if (Boolean(primaryMapTag) !== Boolean(cleanMapTag)) {
            compatible = false;
            reason = "ext-x-map-presence-mismatch";
            break;
          }
          if (primaryMapTag && cleanMapTag) {
            const primaryMap = extractMapInfo(primaryMapTag, primaryBaseUrl);
            const cleanMap = extractMapInfo(cleanMapTag, targetUri);
            if (
              !primaryMap || !cleanMap || !primaryMap.uri || !cleanMap.uri ||
              !areMapUrisEquivalent(primaryMap.uri, cleanMap.uri) ||
              primaryMap.byteRange !== cleanMap.byteRange ||
              (primaryMap.containerExt && cleanMap.containerExt && primaryMap.containerExt !== cleanMap.containerExt)
            ) {
              compatible = false;
              reason = "ext-x-map-uri-or-range-mismatch";
              break;
            }
          }
          if (
            Boolean(primaryAnchor.segment.byteRange) !== Boolean(cleanAnchor.segment.byteRange) ||
            primaryAnchor.segment.hasUnresolvedImplicitByterange ||
            cleanAnchor.segment.hasUnresolvedImplicitByterange ||
            (primaryAnchor.segment.byteRange && primaryAnchor.segment.byteRange !== cleanAnchor.segment.byteRange)
          ) {
            compatible = false;
            reason = "segment-byte-range-mismatch-or-unresolved";
            break;
          }
          const primaryKey = extractKeyInfo(getEffectiveSegmentTag(parsedPrimary, primaryAnchor.index, "#EXT-X-KEY:"), primaryBaseUrl);
          const cleanKey = extractKeyInfo(getEffectiveSegmentTag(parsedClean, cleanAnchor.index, "#EXT-X-KEY:"), targetUri);
          if (
            primaryKey.method !== cleanKey.method ||
            primaryKey.keyFormat !== cleanKey.keyFormat ||
            primaryKey.keyFormatVersions !== cleanKey.keyFormatVersions ||
            primaryKey.iv !== cleanKey.iv ||
            (primaryKey.uri && cleanKey.uri && primaryKey.uri !== cleanKey.uri)
          ) {
            compatible = false;
            reason = "ext-x-key-method-format-iv-or-key-identity-mismatch";
            break;
          }
        }
        if (!compatible) {
          rejectedChecks.add(reason || "map-key-or-range-mismatch");
          continue;
        }

        const primaryFirstExt = getSegmentContainerExt(firstPrimary.segment.uri);
        const cleanFirstExt = getSegmentContainerExt(resolveAbsoluteUri(firstClean.segment.uri, targetUri));
        const primarySecondExt = getSegmentContainerExt(secondPrimary.segment.uri);
        const cleanSecondExt = getSegmentContainerExt(resolveAbsoluteUri(secondClean.segment.uri, targetUri));
        if ((primaryFirstExt && cleanFirstExt && primaryFirstExt !== cleanFirstExt) || (primarySecondExt && cleanSecondExt && primarySecondExt !== cleanSecondExt)) {
          rejectedChecks.add("segment-container-mismatch");
          continue;
        }
        if (!cleanPlaylistHasConsistentMediaFormat(parsedClean, targetUri)) {
          rejectedChecks.add("clean-rendition-media-format-inconsistent");
          continue;
        }
        if (diagnostics) {
          diagnostics.aligned = true;
          diagnostics.reason = null;
          diagnostics.matchedPair = pair;
        }
        return true;
      }
    }

    if (diagnostics) {
      diagnostics.aligned = false;
      diagnostics.reason = rejectedChecks.values().next().value || "no-compatible-consecutive-pdt-anchor-pair";
      diagnostics.rejectedChecks = Array.from(rejectedChecks);
      diagnostics.inspectedPair = firstPair;
    }
    return false;
  }

  function sumSegmentDurationsBefore(parsedPlaylist, index) {
    if (!parsedPlaylist || !Array.isArray(parsedPlaylist.segments) || !Number.isInteger(index) || index <= 0) return 0;
    let total = 0;
    const limit = Math.min(index, parsedPlaylist.segments.length);
    for (let i = 0; i < limit; i += 1) {
      const d = Number(parsedPlaylist.segments[i] && parsedPlaylist.segments[i].duration);
      if (Number.isFinite(d) && d > 0) total += d;
    }
    return total;
  }

  function checkTwitchElapsedSecsCompatibility(primaryManifest, cleanManifest, options = {}) {
    const { parsedPrimary = null, parsedClean = null, anchorPair = null } = options;
    const pMatch = typeof primaryManifest === "string"
      ? primaryManifest.match(/#EXT-X-TWITCH-ELAPSED-SECS:([^\r\n]+)/i)
      : null;
    const cMatch = typeof cleanManifest === "string"
      ? cleanManifest.match(/#EXT-X-TWITCH-ELAPSED-SECS:([^\r\n]+)/i)
      : null;
    const pRaw = pMatch && pMatch[1] ? pMatch[1].trim() : null;
    const cRaw = cMatch && cMatch[1] ? cMatch[1].trim() : null;

    if (pRaw === null && cRaw === null) {
      return { status: "unknown", compatible: false, reason: "elapsed-secs-missing-on-both", bothMissing: true, diffSeconds: null, adjustedViaAnchor: false };
    }
    if (pRaw === null || cRaw === null) {
      return { status: "incompatible", compatible: false, reason: "elapsed-secs-present-on-one-side-only", bothMissing: false, diffSeconds: null, adjustedViaAnchor: false };
    }
    const pVal = Number(pRaw);
    const cVal = Number(cRaw);
    if (!Number.isFinite(pVal) || !Number.isFinite(cVal) || pVal < 0 || cVal < 0) {
      return { status: "incompatible", compatible: false, reason: "invalid-elapsed-secs-metadata", bothMissing: false, diffSeconds: null, adjustedViaAnchor: false };
    }

    const rawDiffSeconds = Number(Math.abs(cVal - pVal).toFixed(3));
    if (rawDiffSeconds <= MAX_SAFE_TIMELINE_JUMP_SECONDS) {
      return { status: "compatible", compatible: true, reason: null, bothMissing: false, diffSeconds: rawDiffSeconds, rawDiffSeconds, adjustedViaAnchor: false };
    }

    if (
      parsedPrimary &&
      parsedClean &&
      anchorPair &&
      Array.isArray(anchorPair.primaryIndices) &&
      Array.isArray(anchorPair.cleanIndices)
    ) {
      const pOffsetSec = sumSegmentDurationsBefore(parsedPrimary, anchorPair.primaryIndices[0]);
      const cOffsetSec = sumSegmentDurationsBefore(parsedClean, anchorPair.cleanIndices[0]);
      const adjustedDiffSeconds = Number(Math.abs((cVal + cOffsetSec) - (pVal + pOffsetSec)).toFixed(3));
      if (adjustedDiffSeconds <= MAX_SAFE_TIMELINE_JUMP_SECONDS) {
        return {
          status: "compatible",
          compatible: true,
          reason: null,
          bothMissing: false,
          diffSeconds: adjustedDiffSeconds,
          rawDiffSeconds,
          adjustedViaAnchor: true
        };
      }
      return {
        status: "incompatible",
        compatible: false,
        reason: "elapsed-secs-mismatch",
        bothMissing: false,
        diffSeconds: adjustedDiffSeconds,
        rawDiffSeconds,
        adjustedViaAnchor: true
      };
    }

    return {
      status: "incompatible",
      compatible: false,
      reason: "elapsed-secs-mismatch",
      bothMissing: false,
      diffSeconds: rawDiffSeconds,
      rawDiffSeconds,
      adjustedViaAnchor: false
    };
  }

  function inspectFreshIndependentCleanMedia(parsedClean, now = Date.now()) {
    if (
      !parsedClean ||
      parsedClean.segments.length < 2 ||
      !parsedClean.hasExplicitMediaSequence ||
      parsedClean.hasInvalidMediaSequence ||
      parsedClean.hasInvalidDiscontinuitySequence ||
      parsedClean.adSegments > 0 ||
      parsedClean.footers.some((tag) => tag.startsWith("#EXT-X-ENDLIST"))
    ) {
      return { valid: false, reason: "not-a-live-clean-media-window" };
    }
    const lastIndex = parsedClean.segments.length - 1;
    const previous = parsedClean.segments[lastIndex - 1];
    const latest = parsedClean.segments[lastIndex];
    if (latest.tags && latest.tags.includes("#EXT-X-DISCONTINUITY")) {
      return { valid: false, reason: "latest-clean-window-crosses-discontinuity" };
    }
    const previousPdt = getSegmentProgramDateTime(previous, parsedClean.segments, lastIndex - 1);
    const latestPdt = getSegmentProgramDateTime(latest, parsedClean.segments, lastIndex);
    if (!Number.isFinite(previousPdt) || !Number.isFinite(latestPdt)) {
      return { valid: false, reason: "clean-live-edge-pdt-missing" };
    }
    if (
      !Number.isFinite(previous.duration) ||
      !Number.isFinite(latest.duration) ||
      previous.duration <= 0 ||
      latest.duration <= 0 ||
      Math.abs(previousPdt + previous.duration * 1000 - latestPdt) > 250
    ) {
      return { valid: false, reason: "clean-live-edge-pdt-not-contiguous" };
    }
    const liveEdgeMs = latestPdt + latest.duration * 1000;
    const liveEdgeAgeMs = now - liveEdgeMs;
    const targetDur = parsedClean.targetDuration || 2;
    const maxLiveEdgeAgeMs = Math.min(12000, Math.max(4000, targetDur * 6000));
    if (!Number.isFinite(liveEdgeAgeMs) || liveEdgeAgeMs < -1000 || liveEdgeAgeMs > maxLiveEdgeAgeMs) {
      return { valid: false, reason: "clean-live-edge-stale", liveEdgeAgeMs, maxLiveEdgeAgeMs };
    }
    return { valid: true, liveEdgeAgeMs, maxLiveEdgeAgeMs };
  }

  function areMediaPlaylistsCompatible(parsedPrimary, parsedClean, targetUri, primaryManifest = "", cleanManifest = "", options = {}) {
    const { isPreRoll = false, primaryBaseUrl = "" } = options;
    if (!parsedPrimary || !parsedClean || parsedClean.segments.length === 0 || parsedPrimary.segments.length === 0) {
      return false;
    }

    let elapsedCheck = checkTwitchElapsedSecsCompatibility(primaryManifest, cleanManifest);
    const mixedMidRoll = !isPreRoll && parsedPrimary.adSegments > 0 && parsedPrimary.adSegments < parsedPrimary.segments.length;
    const allAdMidRoll = !isPreRoll && parsedPrimary.adSegments === parsedPrimary.segments.length;

    if (elapsedCheck.status === "incompatible") {
      if (elapsedCheck.reason !== "elapsed-secs-mismatch" || isPreRoll) {
        return false;
      }
      const anchorDiag = {};
      let aligned = hasAlignedLiveTimeline(parsedPrimary, parsedClean, targetUri, {
        includeAllAdPrimaryAnchors: allAdMidRoll,
        primaryBaseUrl,
        diagnostics: anchorDiag
      });
      if (
        !aligned &&
        mixedMidRoll &&
        anchorDiag.reason === "fewer-than-two-pdt-anchors" &&
        parsedPrimary.adSegments >= 2 &&
        parsedPrimary.segments.length > parsedClean.segments.length + 4
      ) {
        aligned = hasAlignedLiveTimeline(parsedPrimary, parsedClean, targetUri, {
          includeAllAdPrimaryAnchors: true,
          primaryBaseUrl,
          diagnostics: anchorDiag
        });
      }
      if (!aligned || !anchorDiag.matchedPair) {
        return false;
      }
      elapsedCheck = checkTwitchElapsedSecsCompatibility(primaryManifest, cleanManifest, {
        parsedPrimary,
        parsedClean,
        anchorPair: anchorDiag.matchedPair
      });
      if (elapsedCheck.status !== "compatible") {
        return false;
      }
    }

    if (mixedMidRoll) {
      const mixedDiag = {};
      let aligned = hasAlignedLiveTimeline(parsedPrimary, parsedClean, targetUri, { primaryBaseUrl, diagnostics: mixedDiag });
      if (
        !aligned &&
        mixedDiag.reason === "fewer-than-two-pdt-anchors" &&
        parsedPrimary.adSegments >= 2 &&
        parsedPrimary.segments.length > parsedClean.segments.length + 4
      ) {
        aligned = hasAlignedLiveTimeline(parsedPrimary, parsedClean, targetUri, {
          includeAllAdPrimaryAnchors: true,
          primaryBaseUrl
        });
      }
      if (parsedClean.adSegments > 0 || !aligned) return false;
      if (parsedPrimary.targetDuration > 0 && parsedClean.targetDuration > 0 && Math.abs(parsedClean.targetDuration - parsedPrimary.targetDuration) > 2) {
        return false;
      }
      return true;
    }

    const allAdSequenceOffsetIsExtreme =
      allAdMidRoll &&
      parsedPrimary.hasExplicitMediaSequence &&
      parsedClean.hasExplicitMediaSequence &&
      !parsedPrimary.hasInvalidMediaSequence &&
      !parsedClean.hasInvalidMediaSequence &&
      (parsedClean.mediaSequence < parsedPrimary.mediaSequence - 32 ||
        parsedClean.mediaSequence > parsedPrimary.mediaSequence + 32 ||
        parsedPrimary.segments.length > parsedClean.segments.length + 4);

    if (allAdSequenceOffsetIsExtreme) {
      const aligned = hasAlignedLiveTimeline(parsedPrimary, parsedClean, targetUri, {
        includeAllAdPrimaryAnchors: true,
        primaryBaseUrl
      });
      if (parsedClean.adSegments > 0 || !aligned) return false;
      if (parsedPrimary.targetDuration > 0 && parsedClean.targetDuration > 0 && Math.abs(parsedClean.targetDuration - parsedPrimary.targetDuration) > 2) {
        return false;
      }
      return true;
    }

    if (parsedPrimary.targetDuration > 0 && parsedClean.targetDuration > 0) {
      if (Math.abs(parsedClean.targetDuration - parsedPrimary.targetDuration) > 2) {
        return false;
      }
    }

    const pFirst = parsedPrimary.segments[0];
    const cFirst = parsedClean.segments[0];
    const pMapTag = getEffectiveSegmentTag(parsedPrimary, 0, "#EXT-X-MAP:");
    const cMapTag = getEffectiveSegmentTag(parsedClean, 0, "#EXT-X-MAP:");
    if (Boolean(pMapTag) !== Boolean(cMapTag)) return false;
    if (pMapTag && cMapTag) {
      const pMap = extractMapInfo(pMapTag, primaryBaseUrl);
      const cMap = extractMapInfo(cMapTag, targetUri);
      if (!pMap || !cMap || !pMap.uri || !cMap.uri) return false;
      if (pMap.byteRange !== cMap.byteRange) return false;
      if (pMap.containerExt && cMap.containerExt && pMap.containerExt !== cMap.containerExt) return false;
      if (!areMapUrisEquivalent(pMap.uri, cMap.uri)) return false;
    }

    if (Boolean(pFirst && pFirst.byteRange) !== Boolean(cFirst && cFirst.byteRange)) return false;
    if ((pFirst && pFirst.hasUnresolvedImplicitByterange) || (cFirst && cFirst.hasUnresolvedImplicitByterange)) return false;
    if (pFirst && pFirst.byteRange && cFirst && cFirst.byteRange && pFirst.byteRange !== cFirst.byteRange) {
      return false;
    }

    const pKeyTag = getEffectiveSegmentTag(parsedPrimary, 0, "#EXT-X-KEY:") || (primaryManifest.match(/^#EXT-X-KEY:.*$/im) || [null])[0];
    const cKeyTag = getEffectiveSegmentTag(parsedClean, 0, "#EXT-X-KEY:") || (cleanManifest.match(/^#EXT-X-KEY:.*$/im) || [null])[0];
    const pKey = extractKeyInfo(pKeyTag, primaryBaseUrl);
    const cKey = extractKeyInfo(cKeyTag, targetUri);
    if (
      pKey.method !== cKey.method ||
      pKey.keyFormat !== cKey.keyFormat ||
      pKey.keyFormatVersions !== cKey.keyFormatVersions ||
      pKey.iv !== cKey.iv
    ) {
      return false;
    }
    if (cKey.method !== "NONE") {
      if (!cKey.uri || (pKey.uri && pKey.uri !== cKey.uri)) return false;
      if (cKey.method === "AES-128" && !cKey.iv) {
        if (!parsedPrimary.hasExplicitMediaSequence || !parsedClean.hasExplicitMediaSequence) return false;
        if (parsedPrimary.mediaSequence !== parsedClean.mediaSequence) return false;
      }
    }

    const pExt = pFirst && pFirst.uri ? getSegmentContainerExt(pFirst.uri) : "";
    const cExt = cFirst && cFirst.uri ? getSegmentContainerExt(resolveAbsoluteUri(cFirst.uri, targetUri)) : "";
    if (pExt && cExt && pExt !== cExt) return false;

    if (!parsedPrimary.hasExplicitMediaSequence || !parsedClean.hasExplicitMediaSequence) {
      return false;
    }
    if (!isPreRoll) {
      if (parsedClean.discontinuitySequence !== parsedPrimary.discontinuitySequence) {
        return false;
      }
      if (
        parsedClean.mediaSequence < parsedPrimary.mediaSequence - 4 ||
        parsedClean.mediaSequence > parsedPrimary.mediaSequence + 32
      ) {
        return false;
      }
    }

    const pPdt = pFirst && Number.isFinite(pFirst.pdtMs) ? pFirst.pdtMs : null;
    const cPdt = cFirst && Number.isFinite(cFirst.pdtMs) ? cFirst.pdtMs : null;
    if (pPdt !== null && cPdt !== null) {
      const targetDur = parsedPrimary.targetDuration || 2;
      const maxPdtSkewMs = isPreRoll
        ? Math.max(12000, targetDur * 6000)
        : Math.max(4000, targetDur * 2000);
      if (Math.abs(cPdt - pPdt) > maxPdtSkewMs) return false;
      return true;
    }
    return false;
  }

  function parseHeightFromStreamInf(line) {
    const resMatch = line.match(/RESOLUTION=\d+x(\d+)/i);
    if (resMatch) return Number.parseInt(resMatch[1], 10) || 0;
    const videoMatch = line.match(/VIDEO="([^"]+)"/i);
    if (videoMatch) {
      const v = videoMatch[1].toLowerCase();
      if (v === "chunked" || v.includes("source")) return 9999;
      const hm = v.match(/(\d{3,4})p/);
      if (hm) return Number.parseInt(hm[1], 10) || 0;
    }
    return 0;
  }

  function selectVariantCandidates(masterManifest, preferredQuality) {
    const lines = String(masterManifest || "").split(/\r?\n/);
    const variants = [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line.startsWith("#EXT-X-STREAM-INF:")) continue;
      const uri = (lines[i + 1] || "").trim();
      if (!uri || uri.startsWith("#")) continue;
      const videoMatch = line.match(/VIDEO="([^"]+)"/i);
      const video = videoMatch ? videoMatch[1].toLowerCase() : "";
      if (video === "audio_only") {
        i += 1;
        continue;
      }
      const bwMatch = line.match(/BANDWIDTH=(\d+)/i);
      variants.push({
        video,
        height: parseHeightFromStreamInf(line),
        bandwidth: bwMatch ? Number.parseInt(bwMatch[1], 10) : 0,
        uri
      });
      i += 1;
    }
    if (variants.length === 0) return [];

    variants.sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);
    const target = String(preferredQuality || "").toLowerCase();

    if (target && target !== "auto" && target !== "chunked" && target !== "source") {
      const targetMatch = target.match(/(\d{3,4})/);
      const targetH = targetMatch ? Number.parseInt(targetMatch[1], 10) : 0;
      if (targetH > 0) {
        let bestIdx = 0;
        let minDiff = Infinity;
        for (let i = 0; i < variants.length; i += 1) {
          const h = variants[i].height;
          if (h <= 0) continue;
          const diff = Math.abs(h - targetH);
          if (diff < minDiff || (diff === minDiff && h <= targetH)) {
            minDiff = diff;
            bestIdx = i;
          }
        }
        if (bestIdx > 0) {
          const [preferred] = variants.splice(bestIdx, 1);
          variants.unshift(preferred);
        }
      }
    }

    return variants.slice(0, 2);
  }

  function defaultGetDecodedFrameCount(video) {
    if (!video) return null;
    try {
      if (typeof video.getVideoPlaybackQuality === "function") {
        const quality = video.getVideoPlaybackQuality();
        if (quality && Number.isFinite(quality.totalVideoFrames)) {
          return quality.totalVideoFrames;
        }
      }
      if (Number.isFinite(video.webkitDecodedFrameCount)) {
        return video.webkitDecodedFrameCount;
      }
    } catch (_) {}
    return null;
  }

  class TwitchAdblockEngine {
    constructor(options = {}) {
      this.fetchFn = options.fetchFn || ((url, init) => fetch(url, init));
      this.nowFn = typeof options.nowFn === "function" ? options.nowFn : () => Date.now();
      this.onWinningProfile = typeof options.onWinningProfile === "function" ? options.onWinningProfile : () => {};
      this.onAdStateChange = typeof options.onAdStateChange === "function" ? options.onAdStateChange : () => {};
      this.onZeroLiveFallbackChange = typeof options.onZeroLiveFallbackChange === "function" ? options.onZeroLiveFallbackChange : () => {};
      this.onStrictRecoveryNeeded = typeof options.onStrictRecoveryNeeded === "function" ? options.onStrictRecoveryNeeded : () => {};

      this.deviceId = generateDeviceId();
      this.tokenCache = new Map();
      this.backupUrlCache = new Map();
      this.lastCleanSegment = new Map();
      this.stage2CooldownUntil = new Map();
      this.profileCooldowns = new Map();
      this.mp4InitInfoCache = new Map();
      this.ptsProbeCache = new Map();
      this.verifiedPtsProfileCache = new Map();
      this.primarySequenceWatermarks = new Map();
      this.inFlightBackup = new Map();
      this.activeControllers = new Set();

      this.handoffProgress = null;
      this.establishedCleanState = null;
      this.hasPriorDisjointGap = false;

      this.currentChannel = null;
      this.channelEpoch = 0;
      this.isAdActive = false;
      this.activeStage = "idle";
      this.lastAdSignalAt = 0;
      this.lastLiveSegmentsBefore = null;
      this.zeroLiveSince = 0;
      this.zeroLiveFallbackActive = false;
      this.holdTimer = null;
    }

    now() {
      return this.nowFn();
    }

    resetForChannel(channel) {
      const normalized = String(channel || "").trim().toLowerCase();
      this.abortInFlight();
      this.clearHoldTimer();
      this.channelEpoch += 1;
      this.currentChannel = normalized || null;
      this.backupUrlCache.clear();
      this.lastCleanSegment.clear();
      this.stage2CooldownUntil.clear();
      this.profileCooldowns.clear();
      this.mp4InitInfoCache.clear();
      this.ptsProbeCache.clear();
      this.verifiedPtsProfileCache.clear();
      this.primarySequenceWatermarks.clear();
      this.inFlightBackup.clear();
      this.handoffProgress = null;
      this.establishedCleanState = null;
      this.hasPriorDisjointGap = false;
      this.lastAdSignalAt = 0;
      this.lastLiveSegmentsBefore = null;
      this.clearZeroLiveFallback();
      this.setAdState(false, "idle");
    }

    recordDisjointGap() {
      this.hasPriorDisjointGap = true;
    }

    abortInFlight() {
      for (const controller of this.activeControllers) {
        try {
          controller.abort();
        } catch (_) {}
      }
      this.activeControllers.clear();
    }

    destroy() {
      this.abortInFlight();
      this.clearHoldTimer();
      this.clearZeroLiveFallback();
      this.inFlightBackup.clear();
      this.handoffProgress = null;
      this.setAdState(false, "idle");
    }

    clearHoldTimer() {
      if (this.holdTimer !== null) {
        clearTimeout(this.holdTimer);
        this.holdTimer = null;
      }
    }

    refreshHoldTimer() {
      this.clearHoldTimer();
      const scheduledEpoch = this.channelEpoch;
      this.holdTimer = setTimeout(() => {
        this.holdTimer = null;
        if (scheduledEpoch !== this.channelEpoch || !this.isAdActive) return;
        if (this.now() - this.lastAdSignalAt >= AD_HOLD_WINDOW_MS) {
          this.clearZeroLiveFallback();
          this.setAdState(false, "idle");
        }
      }, AD_HOLD_WINDOW_MS);
    }

    clearZeroLiveFallback() {
      const wasActive = this.zeroLiveFallbackActive;
      this.zeroLiveSince = 0;
      this.zeroLiveFallbackActive = false;
      if (wasActive) {
        this.onZeroLiveFallbackChange(false);
      }
    }

    setAdState(isAdActive, stage) {
      const changed = this.isAdActive !== isAdActive || this.activeStage !== stage;
      this.isAdActive = isAdActive;
      this.activeStage = stage;
      if (changed) {
        this.onAdStateChange({ isAdActive, activeStage: stage });
      }
    }

    clearVerifiedPtsCacheForProfile(channel, epoch, profileId) {
      if (!channel || epoch == null || !profileId) return;
      const prefix = `${channel}|${epoch}|${profileId}|`;
      for (const key of Array.from(this.verifiedPtsProfileCache.keys())) {
        if (key.startsWith(prefix)) {
          this.verifiedPtsProfileCache.delete(key);
        }
      }
      this.mp4InitInfoCache.clear();
    }

    recordAndCheckCleanHandoffProgress(options = {}) {
      const {
        channel,
        epoch,
        profileId,
        cleanMediaUrl,
        video,
        getDecodedFrameCount = defaultGetDecodedFrameCount,
        now = this.now()
      } = options;
      if (!video || !cleanMediaUrl || video.isConnected === false) return { stalled: false };
      if (video.paused || video.seeking || video.error) return { stalled: false };
      const curTime = Number(video.currentTime);
      if (!Number.isFinite(curTime) || curTime < 0) return { stalled: false };
      const readyState = Number(video.readyState || 0);
      if (readyState < 1) return { stalled: false };

      const curFrames = typeof getDecodedFrameCount === "function" ? getDecodedFrameCount(video) : null;
      const handoffKey = `${channel || ""}|${epoch}|${profileId || ""}|${normalizePlaylistIdentity(cleanMediaUrl)}`;
      const prev = this.handoffProgress;
      if (!prev || prev.handoffKey !== handoffKey || prev.video !== video) {
        this.handoffProgress = {
          handoffKey,
          profileId: profileId || null,
          cleanMediaUrl,
          video,
          baselineTime: curTime,
          baselineFrames: curFrames,
          firstDeliveredAt: now,
          lastDeliveredAt: now,
          deliveries: 1,
          noProgressDeliveries: 0
        };
        return { stalled: false, deliveries: 1, noProgressDeliveries: 0 };
      }

      prev.deliveries += 1;
      prev.lastDeliveredAt = now;
      const timeAdvanced = curTime > prev.baselineTime + 0.05;
      const framesAvailable = curFrames !== null && prev.baselineFrames !== null;
      const framesAdvanced = framesAvailable ? curFrames > prev.baselineFrames : true;
      if (timeAdvanced && framesAdvanced) {
        prev.baselineTime = curTime;
        prev.baselineFrames = curFrames;
        prev.firstDeliveredAt = now;
        prev.noProgressDeliveries = 0;
        return { stalled: false, progressed: true, deliveries: prev.deliveries, noProgressDeliveries: 0 };
      }

      prev.noProgressDeliveries += 1;
      const elapsedMs = Math.max(0, now - prev.firstDeliveredAt);
      const stalled = prev.noProgressDeliveries >= HANDOFF_STALL_MIN_DELIVERIES && elapsedMs >= HANDOFF_STALL_MIN_MS;
      return {
        stalled,
        deliveries: prev.deliveries,
        noProgressDeliveries: prev.noProgressDeliveries,
        elapsedMs,
        currentTime: Number(curTime.toFixed(6)),
        decodedFrames: curFrames
      };
    }

    getOrderedProfiles(preferredKey) {
      const ordered = TWITCH_PROFILES.slice();
      if (preferredKey) {
        const idx = ordered.findIndex((p) => p.key === preferredKey);
        if (idx > 0) {
          const [pref] = ordered.splice(idx, 1);
          ordered.unshift(pref);
        }
      }
      return ordered;
    }

    async fetchWithTimeout(url, init, timeoutMs, externalSignal) {
      const controller = new AbortController();
      this.activeControllers.add(controller);

      let onExternalAbort = null;
      if (externalSignal) {
        if (externalSignal.aborted) {
          controller.abort();
        } else {
          onExternalAbort = () => controller.abort();
          externalSignal.addEventListener("abort", onExternalAbort, { once: true });
        }
      }

      const timer = setTimeout(() => controller.abort(), Math.max(200, timeoutMs));
      try {
        return await this.fetchFn(url, {
          ...init,
          signal: controller.signal
        });
      } finally {
        clearTimeout(timer);
        this.activeControllers.delete(controller);
        if (externalSignal && onExternalAbort) {
          externalSignal.removeEventListener("abort", onExternalAbort);
        }
      }
    }

    async fetchGqlToken(channel, profile, timeoutMs, signal) {
      const cacheKey = `${channel}:${profile.playerType}:${profile.platform}:${profile.clientId}`;
      const cached = this.tokenCache.get(cacheKey);
      if (cached && this.now() - cached.fetchedAt <= TOKEN_CACHE_TTL_MS) {
        return cached;
      }

      const res = await this.fetchWithTimeout(
        TWITCH_GQL_URL,
        {
          method: "POST",
          credentials: "omit",
          cache: "no-store",
          headers: {
            "Client-ID": profile.clientId,
            "Device-ID": this.deviceId,
            "X-Device-Id": this.deviceId,
            "Content-Type": "application/json",
            Accept: "application/json"
          },
          body: JSON.stringify({
            operationName: "PlaybackAccessToken_Template",
            query: PLAYBACK_TOKEN_QUERY,
            variables: {
              isLive: true,
              login: channel,
              playerType: profile.playerType,
              platform: profile.platform
            }
          })
        },
        timeoutMs,
        signal
      );

      if (!res.ok) {
        throw new Error(`GQL HTTP ${res.status}`);
      }
      const json = await res.json();
      const token = json && json.data && json.data.streamPlaybackAccessToken;
      if (!token || !token.value || !token.signature) {
        throw new Error("No playback token");
      }

      const entry = { value: token.value, signature: token.signature, fetchedAt: this.now() };
      setBoundedMapEntry(this.tokenCache, cacheKey, entry, TOKEN_CACHE_LIMIT);
      return entry;
    }

    buildUsherMasterUrl(channel, profile, token) {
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
      return `https://usher.ttvnw.net/api/channel/hls/${encodeURIComponent(channel)}.m3u8?${params.toString()}`;
    }

    async fetchMp4InitTrackInfo(initMapUrl, signal) {
      if (!initMapUrl) return { status: "missing-fmp4-timescale", trackInfo: null };
      const cachedInit = this.mp4InitInfoCache.get(initMapUrl);
      if (cachedInit) {
        if (cachedInit.expiresAt > this.now() && cachedInit.info) {
          return { status: "ok", trackInfo: cachedInit.info };
        }
        this.mp4InitInfoCache.delete(initMapUrl);
      }
      if (signal && signal.aborted) return { status: "aborted", trackInfo: null };
      try {
        const res = await this.fetchWithTimeout(
          initMapUrl,
          {
            method: "GET",
            credentials: "omit",
            headers: { Range: `bytes=0-${INIT_MAX_PROBE_BYTES - 1}` }
          },
          PROBE_TIMEOUT_MS,
          signal
        );
        if (!res || !res.ok) {
          if (res && (res.status === 403 || res.status === 405 || res.status === 416)) {
            return { status: "range-rejected", trackInfo: null };
          }
          return { status: "http-error", trackInfo: null };
        }
        if (typeof res.arrayBuffer !== "function") return { status: "parse-failed", trackInfo: null };
        const buf = await res.arrayBuffer();
        const info = extractMp4TrackInfo(buf);
        if (!info.tracks.length) return { status: "missing-fmp4-timescale", trackInfo: null };
        setBoundedMapEntry(
          this.mp4InitInfoCache,
          initMapUrl,
          { expiresAt: this.now() + MP4_INIT_CACHE_TTL_MS, info },
          MP4_INIT_CACHE_LIMIT
        );
        return { status: "ok", trackInfo: info };
      } catch (err) {
        if (signal && signal.aborted) return { status: "aborted", trackInfo: null };
        if (err && err.name === "AbortError") return { status: "timeout", trackInfo: null };
        return { status: "cors-or-network", trackInfo: null };
      }
    }

    async probeSegmentPtsSeconds(segmentUrl, containerExt, initMapUrl, signal) {
      if (!segmentUrl) return { status: "parse-failed", timestamps: null };
      const ext = String(containerExt || "").toLowerCase();
      if (ext !== "ts" && ext !== "m4s" && ext !== "mp4" && ext !== "fmp4") {
        return { status: "unsupported-container", timestamps: null };
      }
      const cacheKey = `${this.channelEpoch}|${segmentUrl}|${initMapUrl || ""}`;
      const cachedPts = this.ptsProbeCache.get(cacheKey);
      if (cachedPts) {
        if (cachedPts.expiresAt > this.now()) {
          return { status: "ok", timestamps: cachedPts.timestamps, cached: true };
        }
        this.ptsProbeCache.delete(cacheKey);
      }

      let trackInfo = null;
      if (ext !== "ts") {
        if (!initMapUrl) return { status: "missing-fmp4-timescale", timestamps: null };
        const initRes = await this.fetchMp4InitTrackInfo(initMapUrl, signal);
        if (initRes.status !== "ok" || !initRes.trackInfo) {
          return { status: initRes.status, timestamps: null };
        }
        trackInfo = initRes.trackInfo;
      }

      if (signal && signal.aborted) return { status: "aborted", timestamps: null };
      try {
        const res = await this.fetchWithTimeout(
          segmentUrl,
          {
            method: "GET",
            credentials: "omit",
            headers: { Range: `bytes=0-${PTS_MAX_PROBE_BYTES - 1}` }
          },
          PROBE_TIMEOUT_MS,
          signal
        );
        if (!res || !res.ok) {
          if (res && (res.status === 403 || res.status === 405 || res.status === 416)) {
            return { status: "range-rejected", timestamps: null };
          }
          return { status: "http-error", timestamps: null };
        }
        let buf;
        if (res.body && typeof res.body.getReader === "function") {
          // Bound read strictly to 32 KB even if a CDN ignores Range and returns HTTP 200.
          const reader = res.body.getReader();
          const chunks = [];
          let total = 0;
          try {
            while (total < PTS_MAX_PROBE_BYTES) {
              const step = await reader.read();
              if (!step || step.done || !step.value) break;
              const view = step.value instanceof Uint8Array ? step.value : new Uint8Array(step.value);
              const slice = total + view.byteLength > PTS_MAX_PROBE_BYTES
                ? view.subarray(0, PTS_MAX_PROBE_BYTES - total)
                : view;
              chunks.push(slice);
              total += slice.byteLength;
            }
          } finally {
            try { void reader.cancel(); } catch (_) {}
          }
          const merged = new Uint8Array(total);
          let offset = 0;
          for (let i = 0; i < chunks.length; i += 1) {
            merged.set(chunks[i], offset);
            offset += chunks[i].byteLength;
          }
          buf = merged.buffer;
        } else if (typeof res.arrayBuffer === "function") {
          const fullBuf = await res.arrayBuffer();
          buf = fullBuf.byteLength > PTS_MAX_PROBE_BYTES ? fullBuf.slice(0, PTS_MAX_PROBE_BYTES) : fullBuf;
        } else {
          return { status: "parse-failed", timestamps: null };
        }

        const timestamps = extractMediaTimestamps(buf, ext, { trackInfo });
        const hasAny =
          timestamps.videoPtsSeconds !== null ||
          timestamps.audioPtsSeconds !== null ||
          timestamps.firstPtsSeconds !== null;
        if (!hasAny) return { status: "parse-failed", timestamps: null };
        setBoundedMapEntry(
          this.ptsProbeCache,
          cacheKey,
          { expiresAt: this.now() + PTS_PROBE_CACHE_TTL_MS, timestamps },
          PTS_PROBE_CACHE_LIMIT
        );
        return { status: "ok", timestamps, cached: false };
      } catch (err) {
        if (signal && signal.aborted) return { status: "aborted", timestamps: null };
        if (err && err.name === "AbortError") return { status: "timeout", timestamps: null };
        return { status: "cors-or-network", timestamps: null };
      }
    }

    async probeCrossProfilePtsCompatibility(primaryUrl, parsedPrimary, cleanUrl, parsedClean, signal, metaOpts = {}) {
      const { channel = null, epoch = null, profileId = null } = metaOpts;
      const pIdx = parsedPrimary && Array.isArray(parsedPrimary.segments)
        ? parsedPrimary.segments.findIndex((s) => !s.isAd)
        : -1;
      const primaryIndex = pIdx >= 0 ? pIdx : 0;
      const pSeg = parsedPrimary && parsedPrimary.segments ? parsedPrimary.segments[primaryIndex] : null;
      const cSeg = parsedClean && parsedClean.segments ? parsedClean.segments[0] : null;
      if (!pSeg || !pSeg.uri || !cSeg || !cSeg.uri) {
        return { status: "unknown", reason: "missing-segment-uri" };
      }
      const pResolved = resolveAbsoluteUri(pSeg.uri, primaryUrl);
      const cResolved = resolveAbsoluteUri(cSeg.uri, cleanUrl);
      const pExt = getSegmentContainerExt(pResolved);
      const cExt = getSegmentContainerExt(cResolved);
      if (!pExt || !cExt || (pExt !== cExt && !(pExt === "m4s" && cExt === "mp4") && !(pExt === "mp4" && cExt === "m4s"))) {
        return { status: "unknown", reason: "unsupported-or-mixed-container" };
      }
      const pMapTag = pExt === "ts" ? null : getEffectiveSegmentTag(parsedPrimary, primaryIndex, "#EXT-X-MAP:");
      const cMapTag = cExt === "ts" ? null : getEffectiveSegmentTag(parsedClean, 0, "#EXT-X-MAP:");
      const pInitUrl = pMapTag ? ((extractMapInfo(pMapTag, primaryUrl) || {}).uri || null) : null;
      const cInitUrl = cMapTag ? ((extractMapInfo(cMapTag, cleanUrl) || {}).uri || null) : null;

      const pDisc = parsedPrimary && parsedPrimary.hasExplicitDiscontinuitySequence ? parsedPrimary.discontinuitySequence : "x";
      const cDisc = parsedClean && parsedClean.hasExplicitDiscontinuitySequence ? parsedClean.discontinuitySequence : "x";
      const profileKey = channel && epoch !== null && profileId
        ? `${channel}|${epoch}|${profileId}|pD:${pDisc}|cD:${cDisc}|pE:${pExt}|cE:${cExt}|pI:${pInitUrl || ""}|cI:${cInitUrl || ""}|${normalizePlaylistIdentity(primaryUrl)}|${normalizePlaylistIdentity(cleanUrl)}`
        : null;
      if (profileKey) {
        const cached = this.verifiedPtsProfileCache.get(profileKey);
        if (cached && cached.expiresAt > this.now()) {
          return { status: "compatible", verification: "cached-profile-verified", ...cached.meta };
        }
        if (cached) this.verifiedPtsProfileCache.delete(profileKey);
      }

      const [pProbe, cProbe] = await Promise.all([
        this.probeSegmentPtsSeconds(pResolved, pExt, pInitUrl, signal),
        this.probeSegmentPtsSeconds(cResolved, cExt, cInitUrl, signal)
      ]);

      if (pProbe.status === "aborted" || cProbe.status === "aborted") {
        return { status: "unknown", reason: "stale-pts-probe-discarded" };
      }
      if (pProbe.status === "ok" && cProbe.status === "parse-failed") {
        return { status: "incompatible", reason: "candidate-segment-timestamp-unreadable" };
      }
      if (pProbe.status !== "ok" || cProbe.status !== "ok") {
        return {
          status: "unknown",
          reason: cProbe.status !== "ok" ? cProbe.status : pProbe.status,
          primaryProbeStatus: pProbe.status,
          cleanProbeStatus: cProbe.status
        };
      }

      const pt = pProbe.timestamps;
      const ct = cProbe.timestamps;
      let trackKind = null;
      let primaryPtsSec = null;
      let cleanPtsSec = null;
      if (pt.videoPtsSeconds !== null && ct.videoPtsSeconds !== null) {
        trackKind = "video";
        primaryPtsSec = pt.videoPtsSeconds;
        cleanPtsSec = ct.videoPtsSeconds;
      } else if (pt.audioPtsSeconds !== null && ct.audioPtsSeconds !== null) {
        trackKind = "audio";
        primaryPtsSec = pt.audioPtsSeconds;
        cleanPtsSec = ct.audioPtsSeconds;
      } else {
        return { status: "unknown", reason: "mismatched-audio-video-tracks" };
      }

      const deltaInfo = pExt === "ts"
        ? computeMpegTsTimestampDeltaSeconds(primaryPtsSec, cleanPtsSec)
        : { deltaSeconds: Math.abs(cleanPtsSec - primaryPtsSec), wrapped: false };
      const ptsDeltaSeconds = Number(deltaInfo.deltaSeconds.toFixed(3));
      if (!Number.isFinite(ptsDeltaSeconds) || ptsDeltaSeconds > MAX_SAFE_TIMELINE_JUMP_SECONDS) {
        if (profileKey) this.verifiedPtsProfileCache.delete(profileKey);
        return {
          status: "incompatible",
          reason: "segment-pts-epoch-mismatch",
          trackKind,
          wrapped: deltaInfo.wrapped,
          primaryPtsSec: Number(primaryPtsSec.toFixed(3)),
          cleanPtsSec: Number(cleanPtsSec.toFixed(3)),
          ptsDeltaSeconds
        };
      }

      let audioDeltaSeconds = null;
      if (trackKind === "video" && pt.audioPtsSeconds !== null && ct.audioPtsSeconds !== null) {
        const audioDeltaInfo = pExt === "ts"
          ? computeMpegTsTimestampDeltaSeconds(pt.audioPtsSeconds, ct.audioPtsSeconds)
          : { deltaSeconds: Math.abs(ct.audioPtsSeconds - pt.audioPtsSeconds), wrapped: false };
        audioDeltaSeconds = Number(audioDeltaInfo.deltaSeconds.toFixed(3));
        if (!Number.isFinite(audioDeltaSeconds) || audioDeltaSeconds > MAX_SAFE_TIMELINE_JUMP_SECONDS) {
          if (profileKey) this.verifiedPtsProfileCache.delete(profileKey);
          return {
            status: "incompatible",
            reason: "audio-pts-epoch-mismatch",
            trackKind: "audio",
            wrapped: audioDeltaInfo.wrapped,
            primaryPtsSec: Number(pt.audioPtsSeconds.toFixed(3)),
            cleanPtsSec: Number(ct.audioPtsSeconds.toFixed(3)),
            ptsDeltaSeconds: audioDeltaSeconds
          };
        }
      }

      const meta = {
        trackKind,
        wrapped: deltaInfo.wrapped,
        primaryPtsSec: Number(primaryPtsSec.toFixed(3)),
        cleanPtsSec: Number(cleanPtsSec.toFixed(3)),
        ptsDeltaSeconds,
        ...(audioDeltaSeconds !== null ? { audioDeltaSeconds } : {})
      };
      if (profileKey) {
        setBoundedMapEntry(
          this.verifiedPtsProfileCache,
          profileKey,
          { expiresAt: this.now() + VERIFIED_PTS_PROFILE_TTL_MS, meta },
          VERIFIED_PTS_PROFILE_LIMIT
        );
      }
      return { status: "compatible", verification: "binary-pts-verified", ...meta };
    }

    async verifyCandidateMedia(channel, profileId, variantUrl, rawMediaText, signal, compatOpts = {}) {
      const resolvedMediaText = resolveMediaPlaylistUris(rawMediaText, variantUrl);
      if (!isMediaPlaylist(resolvedMediaText) || hasAdMarkers(resolvedMediaText)) {
        return { ok: false, reason: "ads-or-invalid" };
      }
      const validation = validateMediaPlaylist(resolvedMediaText);
      if (!validation.valid) {
        return { ok: false, reason: "invalid-structure" };
      }
      const parsedClean = parseMediaPlaylist(resolvedMediaText);
      if (parsedClean.segments.length === 0 || parsedClean.adSegments > 0) {
        return { ok: false, reason: "contaminated" };
      }

      const {
        primaryUrl = "",
        primaryManifest = "",
        parsedPrimary = null,
        video = null,
        establishedClean = null
      } = compatOpts;

      if (!parsedPrimary || !primaryManifest) {
        return {
          ok: true,
          manifest: resolvedMediaText,
          parsedClean,
          independentInitialTimeline: false,
          timelineVerificationStatus: "unverified",
          timelineVerificationReason: "no-primary-context"
        };
      }

      const decoderUninitialized =
        !video ||
        !(Number(video.currentTime) > 0) ||
        (Number(video.readyState || 0) < 2 && !(video.buffered && video.buffered.length > 0));
      const isPreRoll = parsedPrimary.adSegments === parsedPrimary.segments.length && decoderUninitialized;

      // Once an independent pre-roll clean backup has started decoding, verify refreshes
      // against that active clean timeline rather than Twitch's reset sequence-0 ad playlist.
      const refManifest = establishedClean ? establishedClean.manifest : primaryManifest;
      const refUrl = establishedClean ? establishedClean.variantUrl : primaryUrl;
      const refParsed = establishedClean ? establishedClean.parsed : parsedPrimary;
      const refIsPreRoll = establishedClean ? false : isPreRoll;

      const standardCompatible = areMediaPlaylistsCompatible(
        refParsed,
        parsedClean,
        variantUrl,
        refManifest,
        resolvedMediaText,
        { isPreRoll: refIsPreRoll, primaryBaseUrl: refUrl }
      );

      let timelineVerificationStatus = "verified";
      let timelineVerificationReason = "elapsed-secs-verified";
      let independentInitialTimeline = false;

      if (standardCompatible) {
        if (!decoderUninitialized) {
          const elapsedPreCheck = checkTwitchElapsedSecsCompatibility(refManifest, resolvedMediaText);
          const ptsCheck = await this.probeCrossProfilePtsCompatibility(
            refUrl,
            refParsed,
            variantUrl,
            parsedClean,
            signal,
            { channel, epoch: this.channelEpoch, profileId }
          );
          if (signal && signal.aborted) {
            return { ok: false, reason: "aborted" };
          }
          if (ptsCheck.status === "incompatible") {
            this.clearVerifiedPtsCacheForProfile(channel, this.channelEpoch, profileId);
            setBoundedMapEntry(this.profileCooldowns, profileId, this.now() + BACKUP_PROFILE_COOLDOWN_MS, 64);
            return { ok: false, reason: ptsCheck.reason || "segment-pts-epoch-mismatch" };
          }
          if (ptsCheck.status === "unknown") {
            const discMismatch = Boolean(
              refParsed.hasExplicitDiscontinuitySequence &&
              parsedClean.hasExplicitDiscontinuitySequence &&
              refParsed.discontinuitySequence !== parsedClean.discontinuitySequence
            );
            const riskyUnknownFallback = Boolean(
              elapsedPreCheck.status === "unknown" ||
              elapsedPreCheck.status === "incompatible" ||
              elapsedPreCheck.adjustedViaAnchor === true ||
              discMismatch ||
              this.hasPriorDisjointGap
            );
            if (riskyUnknownFallback) {
              setBoundedMapEntry(this.profileCooldowns, profileId, this.now() + 15000, 64);
              return { ok: false, reason: "timeline-verification-unknown" };
            }
            timelineVerificationStatus = "elapsed-secs-only";
            timelineVerificationReason = ptsCheck.reason || "pts-probe-unavailable";
          } else {
            timelineVerificationStatus = "verified";
            timelineVerificationReason = ptsCheck.verification || "binary-pts-verified";
          }
        }
        return {
          ok: true,
          manifest: resolvedMediaText,
          parsedClean,
          independentInitialTimeline: Boolean(establishedClean && establishedClean.independentInitialTimeline),
          timelineVerificationStatus,
          timelineVerificationReason
        };
      }

      if (isPreRoll && decoderUninitialized) {
        const freshness = inspectFreshIndependentCleanMedia(parsedClean, this.now());
        const targetDurationOk =
          !parsedPrimary.targetDuration ||
          !parsedClean.targetDuration ||
          Math.abs(parsedClean.targetDuration - parsedPrimary.targetDuration) <= 2;
        const consistentFormat = cleanPlaylistHasConsistentMediaFormat(parsedClean, variantUrl);
        if (freshness.valid && targetDurationOk && consistentFormat) {
          independentInitialTimeline = true;
          timelineVerificationStatus = "independent-initial-live";
          timelineVerificationReason = "fresh-clean-live-window";
          return {
            ok: true,
            manifest: resolvedMediaText,
            parsedClean,
            independentInitialTimeline,
            timelineVerificationStatus,
            timelineVerificationReason
          };
        }
      }

      return { ok: false, reason: "timeline-incompatible" };
    }

    async probeProfile(channel, profile, preferredQuality, deadline, signal, compatOpts = {}) {
      const remainingForToken = Math.max(200, deadline - this.now());
      const token = await this.fetchGqlToken(
        channel,
        profile,
        Math.min(STAGE2_REQUEST_TIMEOUT_MS, remainingForToken),
        signal
      );
      if (signal && signal.aborted) throw new Error("aborted");
      if (this.now() >= deadline) throw new Error("budget");

      const masterUrl = this.buildUsherMasterUrl(channel, profile, token);
      const remainingForMaster = Math.max(200, deadline - this.now());
      const masterRes = await this.fetchWithTimeout(
        masterUrl,
        { cache: "no-store" },
        Math.min(STAGE2_REQUEST_TIMEOUT_MS, remainingForMaster),
        signal
      );
      if (!masterRes.ok) throw new Error(`Usher HTTP ${masterRes.status}`);
      const masterText = await masterRes.text();
      if (!isMasterPlaylist(masterText)) throw new Error("bad-master");

      const candidates = selectVariantCandidates(masterText, preferredQuality);
      if (candidates.length === 0) throw new Error("no-variants");

      for (let i = 0; i < candidates.length; i += 1) {
        if ((signal && signal.aborted) || this.now() >= deadline) {
          throw new Error("budget");
        }
        const candidate = candidates[i];
        const remainingForMedia = Math.max(200, deadline - this.now());
        const mediaRes = await this.fetchWithTimeout(
          candidate.uri,
          { cache: "no-store" },
          Math.min(STAGE2_REQUEST_TIMEOUT_MS, remainingForMedia),
          signal
        );
        if (!mediaRes.ok) continue;
        const effectiveMediaUrl = mediaRes.url || candidate.uri;
        const mediaText = await mediaRes.text();
        const verified = await this.verifyCandidateMedia(
          channel,
          profile.id,
          effectiveMediaUrl,
          mediaText,
          signal,
          compatOpts
        );
        if (!verified.ok) continue;
        return {
          profileKey: profile.key,
          profileId: profile.id,
          variantUrl: effectiveMediaUrl,
          manifest: verified.manifest,
          parsedClean: verified.parsedClean,
          independentInitialTimeline: verified.independentInitialTimeline,
          timelineVerificationStatus: verified.timelineVerificationStatus,
          timelineVerificationReason: verified.timelineVerificationReason
        };
      }
      throw new Error("ads-or-incompatible");
    }

    async raceProfiles(channel, profiles, preferredQuality, deadline, outerSignal, compatOpts = {}) {
      if (!profiles.length || this.now() >= deadline) return null;
      const raceController = new AbortController();
      const onOuterAbort = () => raceController.abort();
      if (outerSignal) {
        if (outerSignal.aborted) return null;
        outerSignal.addEventListener("abort", onOuterAbort, { once: true });
      }
      const timer = setTimeout(() => raceController.abort(), Math.max(200, deadline - this.now()));
      try {
        const winner = await Promise.any(
          profiles.map((profile) => this.probeProfile(channel, profile, preferredQuality, deadline, raceController.signal, compatOpts))
        );
        raceController.abort();
        return winner;
      } catch (_) {
        return null;
      } finally {
        clearTimeout(timer);
        if (outerSignal) {
          outerSignal.removeEventListener("abort", onOuterAbort);
        }
      }
    }

    async fetchCleanBackupMedia(channel, preferredQuality, excludeProfileKey, outerSignal, compatOpts = {}) {
      const cooldownUntil = this.stage2CooldownUntil.get(channel) || 0;
      if (cooldownUntil > 0) {
        if (this.now() < cooldownUntil) return null;
        this.stage2CooldownUntil.delete(channel);
      }

      const existingFlight = this.inFlightBackup.get(channel);
      if (existingFlight) {
        return existingFlight;
      }

      const flight = this.runBackupSearch(channel, preferredQuality, excludeProfileKey, outerSignal, compatOpts).finally(() => {
        if (this.inFlightBackup.get(channel) === flight) {
          this.inFlightBackup.delete(channel);
        }
      });
      this.inFlightBackup.set(channel, flight);
      return flight;
    }

    async runBackupSearch(channel, preferredQuality, excludeProfileKey, outerSignal, compatOpts = {}) {
      const now = this.now();
      const establishedClean =
        this.establishedCleanState &&
        this.establishedCleanState.channel === channel &&
        this.establishedCleanState.epoch === this.channelEpoch
          ? this.establishedCleanState
          : null;

      // Reuse a clean backup stream until it serves ads, fails compatibility/PTS, stalls, or errors HTTP.
      const cached = this.backupUrlCache.get(channel);
      if (cached && (this.profileCooldowns.get(cached.profileId) || 0) <= now) {
        try {
          const res = await this.fetchWithTimeout(
            cached.variantUrl,
            { cache: "no-store" },
            STAGE2_REQUEST_TIMEOUT_MS,
            outerSignal
          );
          if (res.ok) {
            const effectiveUrl = res.url || cached.variantUrl;
            const text = await res.text();
            const verified = await this.verifyCandidateMedia(
              channel,
              cached.profileId,
              effectiveUrl,
              text,
              outerSignal,
              {
                ...compatOpts,
                establishedClean: cached.independentInitialTimeline ? {
                  manifest: cached.lastVerifiedMediaText,
                  variantUrl: cached.variantUrl,
                  parsed: cached.lastParsedClean,
                  independentInitialTimeline: true
                } : establishedClean
              }
            );
            if (verified.ok) {
              const progressCheck = this.recordAndCheckCleanHandoffProgress({
                channel,
                epoch: this.channelEpoch,
                profileId: cached.profileId,
                cleanMediaUrl: effectiveUrl,
                video: compatOpts.video,
                getDecodedFrameCount: compatOpts.getDecodedFrameCount,
                now: this.now()
              });
              if (progressCheck.stalled) {
                this.backupUrlCache.delete(channel);
                this.handoffProgress = null;
                this.clearVerifiedPtsCacheForProfile(channel, this.channelEpoch, cached.profileId);
                setBoundedMapEntry(this.profileCooldowns, cached.profileId, this.now() + BACKUP_PROFILE_COOLDOWN_MS, 64);
              } else {
                cached.variantUrl = effectiveUrl;
                cached.lastVerifiedMediaText = verified.manifest;
                cached.lastParsedClean = verified.parsedClean;
                cached.fetchedAt = this.now();
                this.establishedCleanState = {
                  channel,
                  epoch: this.channelEpoch,
                  variantUrl: effectiveUrl,
                  manifest: verified.manifest,
                  parsed: verified.parsedClean,
                  independentInitialTimeline: Boolean(cached.independentInitialTimeline || verified.independentInitialTimeline)
                };
                return {
                  manifest: verified.manifest,
                  profileKey: cached.profileKey,
                  profileId: cached.profileId,
                  variantUrl: effectiveUrl,
                  timelineVerificationStatus: verified.timelineVerificationStatus,
                  timelineVerificationReason: verified.timelineVerificationReason
                };
              }
            }
          }
        } catch (_) {}
        this.backupUrlCache.delete(channel);
      }

      const deadline = this.now() + STAGE2_WATERFALL_BUDGET_MS;
      const searchCompatOpts = { ...compatOpts, establishedClean };
      const allCandidates = TWITCH_PROFILES.filter((p) => p.key !== excludeProfileKey);
      const nonCooled = allCandidates.filter((p) => (this.profileCooldowns.get(p.id) || 0) <= this.now());
      const candidates = nonCooled.length > 0 ? nonCooled : allCandidates;
      const firstBatch = candidates.slice(0, 3);
      const secondBatch = candidates.slice(3);

      let winner = await this.raceProfiles(channel, firstBatch, preferredQuality, deadline, outerSignal, searchCompatOpts);
      if (!winner && secondBatch.length > 0 && this.now() < deadline && !(outerSignal && outerSignal.aborted)) {
        winner = await this.raceProfiles(channel, secondBatch, preferredQuality, deadline, outerSignal, searchCompatOpts);
      }

      if (winner) {
        setBoundedMapEntry(
          this.backupUrlCache,
          channel,
          {
            variantUrl: winner.variantUrl,
            profileKey: winner.profileKey,
            profileId: winner.profileId,
            lastVerifiedMediaText: winner.manifest,
            lastParsedClean: winner.parsedClean,
            independentInitialTimeline: winner.independentInitialTimeline,
            fetchedAt: this.now()
          },
          BACKUP_URL_CACHE_LIMIT
        );
        this.establishedCleanState = {
          channel,
          epoch: this.channelEpoch,
          variantUrl: winner.variantUrl,
          manifest: winner.manifest,
          parsed: winner.parsedClean,
          independentInitialTimeline: winner.independentInitialTimeline
        };
        this.recordAndCheckCleanHandoffProgress({
          channel,
          epoch: this.channelEpoch,
          profileId: winner.profileId,
          cleanMediaUrl: winner.variantUrl,
          video: compatOpts.video,
          getDecodedFrameCount: compatOpts.getDecodedFrameCount,
          now: this.now()
        });
        this.onWinningProfile(winner.profileKey);
        return {
          manifest: winner.manifest,
          profileKey: winner.profileKey,
          profileId: winner.profileId,
          variantUrl: winner.variantUrl,
          timelineVerificationStatus: winner.timelineVerificationStatus,
          timelineVerificationReason: winner.timelineVerificationReason
        };
      }

      setBoundedMapEntry(this.stage2CooldownUntil, channel, this.now() + STAGE2_FAIL_COOLDOWN_MS, STAGE2_COOLDOWN_LIMIT);
      return null;
    }

    checkAndRecordPrimaryWatermark(channel, primaryUrl, parsedPrimary, rawManifest) {
      if (!parsedPrimary || !parsedPrimary.hasExplicitMediaSequence || parsedPrimary.hasInvalidMediaSequence) {
        return { stale: false };
      }
      if (!validateMediaPlaylist(rawManifest).valid) {
        return { stale: false };
      }
      const hasActualAds = hasAdMarkers(rawManifest) && parsedPrimary.adSegments > 0;
      const sequenceKey = `${channel || "unknown"}|${this.channelEpoch}|${normalizePlaylistIdentity(primaryUrl)}`;
      const previous = this.primarySequenceWatermarks.get(sequenceKey);
      if (
        previous &&
        (parsedPrimary.mediaSequence < previous.sequence ||
          (parsedPrimary.mediaSequence === previous.sequence && previous.clean && hasActualAds))
      ) {
        return { stale: true };
      }
      if (!previous || parsedPrimary.mediaSequence > previous.sequence) {
        setBoundedMapEntry(
          this.primarySequenceWatermarks,
          sequenceKey,
          { sequence: parsedPrimary.mediaSequence, clean: !hasActualAds },
          PRIMARY_SEQUENCE_WATERMARK_LIMIT
        );
      } else if (!hasActualAds && !previous.clean) {
        setBoundedMapEntry(
          this.primarySequenceWatermarks,
          sequenceKey,
          { sequence: parsedPrimary.mediaSequence, clean: true },
          PRIMARY_SEQUENCE_WATERMARK_LIMIT
        );
      }
      return { stale: false };
    }

    onCleanMediaPlaylist(channel, manifest, primaryUrl = "") {
      const parsed = parseMediaPlaylist(manifest);
      if (primaryUrl) {
        const wm = this.checkAndRecordPrimaryWatermark(channel, primaryUrl, parsed, manifest);
        if (wm.stale) return { stale: true };
      }
      if (channel) {
        const cleanSeg = extractLastCleanSegment(manifest);
        if (cleanSeg) {
          setBoundedMapEntry(this.lastCleanSegment, channel, cleanSeg, LAST_CLEAN_SEGMENT_LIMIT);
        }
      }
      this.establishedCleanState = null;
      this.handoffProgress = null;
      if (this.isAdActive) {
        if (this.activeStage === "stage-3-strict" && this.lastLiveSegmentsBefore === 0) {
          this.lastLiveSegmentsBefore = null;
          this.onStrictRecoveryNeeded(250);
        }
        const withinHoldWindow = this.now() - this.lastAdSignalAt < AD_HOLD_WINDOW_MS;
        if (!withinHoldWindow) {
          this.clearHoldTimer();
          this.lastLiveSegmentsBefore = null;
          this.clearZeroLiveFallback();
          this.setAdState(false, "idle");
        }
      }
      return { stale: false };
    }

    applySafeNoBackupFiltering(manifest, parsedPrimary, primaryUrl) {
      const rewritten = rewriteMediaPlaylist(manifest, {
        strictMode: true,
        primaryBaseUrl: primaryUrl || null,
        parsedPrimary
      });
      if (!rewritten.usedSafeFallback) {
        return { manifest: rewritten.manifest, stats: rewritten.stats, mode: "safe-strip" };
      }
      const gapResult = markAdSegmentsAsGaps(manifest, {
        parsedPrimary,
        primaryBaseUrl: primaryUrl || null
      });
      if (gapResult.ok) {
        return {
          manifest: gapResult.manifest,
          stats: {
            totalSegments: parsedPrimary.segments.length,
            adSegmentsBefore: parsedPrimary.adSegments,
            liveSegmentsBefore: parsedPrimary.segments.length - parsedPrimary.adSegments,
            swappedCount: 0,
            strippedCount: gapResult.gapMarkedCount,
            remainingSegments: parsedPrimary.segments.length
          },
          mode: "gap"
        };
      }
      return { manifest: rewritten.manifest, stats: rewritten.stats, mode: "safe-fallback" };
    }

    async processMediaPlaylist(channel, manifest, preferredQuality, primaryProfileKey, outerSignal, context = {}) {
      if (!isMediaPlaylist(manifest)) {
        return { manifest, stage: "passthrough", stats: null };
      }

      const primaryUrl = (context && typeof context.primaryUrl === "string") ? context.primaryUrl : "";
      const video = (context && context.video) || null;
      const getDecodedFrameCount = (context && typeof context.getDecodedFrameCount === "function")
        ? context.getDecodedFrameCount
        : defaultGetDecodedFrameCount;

      if (!hasAdMarkers(manifest)) {
        const res = this.onCleanMediaPlaylist(channel, manifest, primaryUrl);
        return { manifest, stage: res && res.stale ? "stale-ignored" : "clean", stats: null };
      }

      const parsedPrimary = parseMediaPlaylist(manifest);
      if (primaryUrl) {
        const wm = this.checkAndRecordPrimaryWatermark(channel, primaryUrl, parsedPrimary, manifest);
        if (wm.stale) {
          return { manifest, stage: "stale-ignored", stats: null };
        }
      }

      this.lastAdSignalAt = this.now();
      this.refreshHoldTimer();

      const requestEpoch = this.channelEpoch;
      let backupResult = null;
      if (channel) {
        backupResult = await this.fetchCleanBackupMedia(
          channel,
          preferredQuality,
          primaryProfileKey,
          outerSignal,
          { primaryUrl, primaryManifest: manifest, parsedPrimary, video, getDecodedFrameCount }
        );
        if (requestEpoch !== this.channelEpoch || (this.currentChannel && channel !== this.currentChannel)) {
          const staleFiltered = this.applySafeNoBackupFiltering(manifest, parsedPrimary, primaryUrl);
          return { manifest: staleFiltered.manifest, stage: "stage-3-strict", stats: staleFiltered.stats };
        }
      }

      if (backupResult) {
        const wasZeroLiveFallback = this.zeroLiveFallbackActive;
        if (this.zeroLiveSince !== 0 || this.zeroLiveFallbackActive) {
          this.clearZeroLiveFallback();
        }
        const backupParsed = parseMediaPlaylist(backupResult.manifest);
        const output = buildCleanBackupPlaylist(parsedPrimary, backupParsed);
        this.setAdState(true, "stage-2-waterfall");
        this.lastLiveSegmentsBefore = parsedPrimary.segments.length - parsedPrimary.adSegments;
        if (wasZeroLiveFallback) {
          this.onStrictRecoveryNeeded(150);
        }
        return {
          manifest: output.manifest,
          stage: "stage-2-waterfall",
          stats: output.stats,
          timelineVerificationStatus: backupResult.timelineVerificationStatus,
          timelineVerificationReason: backupResult.timelineVerificationReason
        };
      }

      const liveSegmentsBefore = parsedPrimary.segments.length - parsedPrimary.adSegments;
      const wasZeroLiveFallback = this.zeroLiveFallbackActive;
      if (liveSegmentsBefore === 0) {
        if (this.zeroLiveSince === 0) {
          this.zeroLiveSince = this.now();
        } else if (!this.zeroLiveFallbackActive && this.now() - this.zeroLiveSince >= ZERO_LIVE_FALLBACK_THRESHOLD_MS) {
          this.zeroLiveFallbackActive = true;
          this.onZeroLiveFallbackChange(true);
        }
      } else if (this.zeroLiveSince !== 0 || this.zeroLiveFallbackActive) {
        this.clearZeroLiveFallback();
      }

      if (this.zeroLiveFallbackActive) {
        this.setAdState(true, "stage-3-muted");
        this.lastLiveSegmentsBefore = liveSegmentsBefore;
        return {
          manifest,
          stage: "stage-3-muted",
          stats: {
            totalSegments: parsedPrimary.segments.length,
            adSegmentsBefore: parsedPrimary.adSegments,
            liveSegmentsBefore,
            swappedCount: 0,
            strippedCount: 0,
            remainingSegments: parsedPrimary.segments.length
          }
        };
      }

      const filtered = this.applySafeNoBackupFiltering(manifest, parsedPrimary, primaryUrl);
      const isNewAdBreak = !this.isAdActive;
      this.setAdState(true, "stage-3-strict");

      const liveTransitionedFromZero = this.lastLiveSegmentsBefore === 0 && liveSegmentsBefore >= 1;
      this.lastLiveSegmentsBefore = liveSegmentsBefore;
      if (liveTransitionedFromZero || (filtered.stats.strippedCount > 0 && isNewAdBreak)) {
        this.onStrictRecoveryNeeded(liveTransitionedFromZero ? 250 : 0);
      } else if (wasZeroLiveFallback) {
        this.onStrictRecoveryNeeded(150);
      }

      return {
        manifest: filtered.manifest,
        stage: "stage-3-strict",
        stats: filtered.stats,
        filterMode: filtered.mode
      };
    }
  }

  window.StreamPreviewAdblock = {
    AD_MARKERS,
    TWITCH_PROFILES,
    MPEG_TS_WRAP_SECONDS,
    hasAdMarkers,
    getMatchedAdMarkers,
    isMasterPlaylist,
    isMediaPlaylist,
    extractChannelFromUrl,
    parseMediaPlaylist,
    validateMediaPlaylist,
    markAdSegmentsAsGaps,
    extractLastCleanSegment,
    rewriteMediaPlaylist,
    resolveMediaPlaylistUris,
    selectVariantCandidates,
    computeMpegTsTimestampDeltaSeconds,
    extractMp4TrackInfo,
    extractMediaTimestamps,
    extractFirstMediaTimestampSeconds,
    extractMp4Timescale,
    hasAlignedLiveTimeline,
    checkTwitchElapsedSecsCompatibility,
    areMediaPlaylistsCompatible,
    inspectFreshIndependentCleanMedia,
    TwitchAdblockEngine
  };
})();
