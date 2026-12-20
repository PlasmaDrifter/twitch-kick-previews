Stream Previews v0.7.4 - Release Notes

What's New:
- Much faster previews: Streams now start playing directly in a lightweight built-in player instead of loading the full Twitch or Kick player page every time you hover. Most Twitch previews load in under half a second.
- Better video quality: Previews still open quickly at 480p and smoothly switch up to 1080p when you pin a window, without reloading.
- More reliable playback: Fixed a bug in Firefox that could leave some Twitch previews stuck on a black screen. If the fast player ever hits an error, it automatically falls back to the normal Twitch or Kick player.
- Smarter ad skipping: Checks for backup streams only when ads appear instead of on every hover, reducing unnecessary background traffic and delays.
- Small usability fixes: Improved detection of recommended channels on Twitch and www.kick.com links, fixed a few rare hover and message-timing glitches, kept the loading spinner visible until video starts, and added clear offline messages when a stream isn't live.

Note: This update adds permission for Kick's video servers (live-video.net) so Kick previews can load directly, and includes the unmodified hls.js library (v1.7.5) for playback.
