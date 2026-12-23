Stream Previews v0.7.8 - Release Notes

What's New:
- Updated built-in Twitch ad blocking in the fast hover preview player to incorporate Twitch Adblock v2.1.1 stability improvements (building on v2.0.2 added in v0.7.7).
- Better ad handling without broken streams: when Twitch puts ads inside a playlist where removing them would break stream ordering, the player now marks those ad slots as HLS gaps so the preview skips them cleanly instead of stalling or falling back to the slower Twitch embed.
- Safer backup stream switching: checks playlist timestamps, headers, encryption tags, and video/audio binary timing (for both MPEG-TS and fMP4 streams) before switching feeds, preventing multi-hour timeline jumps and playback freezes.
- Automatic stall recovery: if a backup feed stops advancing during playback, the player detects it, puts that feed on a short cooldown, and switches to another working backup automatically.
- Keeps the 5-second safety fallback: if Twitch serves ads across every backup feed at once, the preview mutes and stays playable instead of getting stuck on a black screen, then recovers once live video returns.
- Improved long-term memory stability by capping internal adblock caches and preventing stale playlist refreshes from reverting a live stream back to ads.
- Improved popup readability by raising 10px badge and keyboard shortcut labels to 11px (from v0.7.7).
