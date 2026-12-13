# Stream Previews v0.7.3 - AMO Release Notes

What's New in Version 0.7.3:

- Ad-Free Twitch Preview Playback:
  Added hybrid HLS ad filtering and a clean backup stream fetcher for Twitch preview frames, and hides player ad overlay banners.

- Faster Startup & Lower Resource Usage:
  Added preconnect hints for Twitch and Kick player frames, prevented hover delay resets inside cards, deferred title API requests until hover intent is confirmed, and removed continuous playback polling and hidden spinner animations.

- Hover, Sidebar & Control Fixes:
  Fixed Twitch and Kick sidebar bounds and offline detection, ignored clip/subpage links, fixed fast-pin quality upgrades and Auto quality switching, forwarded keyboard shortcuts from focused player frames, avoided modifier key conflicts, and preserved floating positions after Play Together mode.

- Security & Packaging:
  Replaced innerHTML usage with DOM construction and moved player helpers into dedicated packaged scripts.
