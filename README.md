# Sponsor Desk

Check and fix sponsor art for stadium and arena LED boards, right in the browser.

Drop a game's sponsor files, see in plain English what's wrong with each one (wrong size,
wrong shape, not whole seconds, odd frame rate, print colours, see-through areas), fix it with
one click, and download a build-ready package for the board operator:

```
<Sport> <date> vs <Opponent> - LED changes/
  CHANGES.txt / CHANGES.csv     what's added, updated, removed; lengths; plays per loop
  01_BUILD READY/<BOARD>_<WxH>/ files named <Sponsor>_<Sport>_<Board>_<WxH>.<ext>
  02_ORIGINALS/                 every file exactly as delivered
  03_NEEDS NEW ART/             files that can't be fixed here, with the reason
```

Nothing is uploaded: probing, fixing (canvas for stills, ffmpeg.wasm for video) and zipping all
happen on the user's computer. A venue's boards travel inside the link (`#s=...`, a compressed
JSON spec in the URL fragment, which browsers never send to the server), so this site holds no
venue's details.

Files are matched to boards by measured pixels, never by the board word in a filename.

Tests: `node --test tests/*.test.mjs` (needs ffmpeg on PATH for the video fixtures).

Third-party: ffmpeg.wasm (MIT) with @ffmpeg/core (GPL-2.0-or-later, includes x264; source at
https://github.com/ffmpegwasm/ffmpeg.wasm), fflate (MIT), IBM Plex and Barlow fonts (SIL OFL).
Licences in `vendor/`.
