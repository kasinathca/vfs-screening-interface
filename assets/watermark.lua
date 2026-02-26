--[[
  VFS Screening Watermark
  ──────────────────────────────────────────────────────────────────────────────
  Persistent, semi-transparent watermark rendered directly into the mpv OSD
  using ASS (Advanced SubStation Alpha) drawing commands.

  The watermark appears in the bottom-right corner at all times during playback.
  It is not burned into the file — it only shows during the screening session.

  ASS tag reference used here:
    \an3       = alignment: bottom-right
    \fs        = font size (in virtual 720p units, scales with resolution)
    \alpha&Hxx = opacity (hex: &H00 = fully opaque, &HFF = fully transparent)
    \c&HBBGGRR = text colour (ASS is BGR)      → white = &HFFFFFF
    \bord      = border width (creates a subtle shadow/outline)
    \shad      = shadow depth
    \fn        = font name (mpv will fall back gracefully if not found)
--]]

local function set_watermark()
  -- &H70& ≈ 56% opacity — visible but not distracting
  mp.set_osd_ass(0, 0, table.concat({
    "{\\an3",           -- anchor: bottom-right
    "\\fn Bebas Neue",  -- font (matches the UI; mpv falls back to system default)
    "\\fs22",           -- font size
    "\\alpha&H70&",     -- transparency
    "\\c&HFFFFFF&",     -- white text
    "\\bord1.2",        -- thin border for legibility on bright frames
    "\\shad1",          -- soft shadow
    "}",
    "VFS  ·  VIT FILM SOCIETY",
  }))
end

-- Draw on every video frame
mp.register_event("start-file",   set_watermark)
mp.register_event("playback-restart", set_watermark)

-- Also redraw after a seek, in case it was cleared
mp.register_event("seek", set_watermark)
