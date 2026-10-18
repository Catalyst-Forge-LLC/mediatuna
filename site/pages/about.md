---
title: "Play the recordings you kept."
description: "Old camcorder clips and audio should be easy to open. MediaTuna makes MP4 and MP3 playback copies on your computer, carrying dates and tags across when they are available."
order: 1
---

<section class="value-hero" aria-label="MediaTuna overview"><div class="value-intro"><p class="value-kind">Local command-line tool for home media</p><h1>Play the recordings you kept.</h1><p class="value-lede">Old camcorder clips and audio should be easy to open. MediaTuna makes MP4 and MP3 playback copies on your computer, carrying dates and tags across when they are available.</p><div class="cta-row"><a class="cta cta-primary" href="/install">Install MediaTuna</a><a class="cta cta-secondary" href="/docs/archive-example/">See an archive example</a></div><p class="value-limit">Preview with --dry-run first. Conversion is lossy, and these copies are not a backup. Keep the originals backed up separately. Deletion requires your request and confirmation.</p></div><figure class="value-proof"><figcaption>Illustrative conversion plan</figcaption><p><strong>On the old drive</strong><br><code>2010-09-24-Recording011.AVI</code></p><div class="value-result"><p><strong>A modern playback copy</strong><br>MP4 video, with a date from the filename when available.</p></div><p><strong>Before writing</strong><br>Read the planned names and date sources. Try a short sample.</p><p class="value-note">Later runs skip work already converted. Dates are not invented.</p></figure></section>

## First archive

Keep a backup you can restore. Preview, try a short clip, then write the new files somewhere other than the originals.

```bash
mediatuna "./archives/sample-shelf" --dry-run --output "./converted"
mediatuna "./archives/sample-shelf" --sample 20 --output "./samples"
mediatuna "./archives/sample-shelf" --output "./converted"
```

A fictional shelf (`2010-09-24-Recording011.AVI`, `16-05-24-17-19-01.MOV`, `picnic-clip.wav`, `porch-talk.mp3`) shows planned names, date sources, and the next-run `skip (exists)` / `skip (normalized)` result in [Archive example](/docs/archive-example/).

## What you get

- Camcorder and home video → MP4
- Old audio → MP3, or skip when it is already fine
- Dates from tags or filenames when those exist, not guessed clocks
- Skip work that is already done
- Help when recovered files have no names

The format list and the rest of the options live in the [docs](/docs/).

## Important caveats

<div class="mesh-panel">
  <p>Encoding is lossy, so the new files are not a perfect copy of the old ones. Safety is <a href="/docs/safety/">not a guarantee</a>.</p>
</div>

<p class="kicker">Media + tune-a. You cannot tune a fish. You can make the files play.</p>

<div class="cta-row">
  <a class="cta cta-primary" href="/install">Get started →</a>
  <a class="cta cta-secondary" href="/writing">Read the posts</a>
</div>

Built by [Catalyst Forge LLC](https://www.catalystforge.com).
