---
title: "Play the recordings you kept."
description: "Old camcorder clips and audio should be easy to open. MediaTuna makes MP4 and MP3 playback copies on your computer, carrying dates and tags across when they are available."
order: 1
---

<section class="value-hero" aria-label="MediaTuna overview"><div class="value-intro"><div class="value-headline"><p class="value-kind">Local command-line tool for home media</p><h1>Play the recordings you kept.</h1></div><div class="value-pitch"><p class="value-lede">Old camcorder clips and audio should be easy to open. MediaTuna makes MP4 and MP3 playback copies on your computer, carrying dates and tags across when they are available.</p><div class="cta-row"><a class="cta cta-primary" href="/install">Install MediaTuna</a><a class="cta cta-secondary" href="#conversion-example">See the planned playback copy</a></div><p class="value-limit">Preview with --dry-run first. Conversion is lossy, and these copies are not a backup. Keep the originals backed up separately. Deletion requires your request and confirmation.</p></div></div>
<figure class="value-proof worked-example" id="conversion-example" tabindex="-1">
<figcaption>Give an old camcorder clip a playback copy you can identify</figcaption>
<p class="example-context">One file from the fictional archive walkthrough. The plan shows the destination and date source before conversion writes anything.</p>
<section class="example-step" aria-labelledby="example-step-1">
<h2 id="example-step-1"><span>1 · Original recording</span> An AVI with a date in its name</h2>
<pre><code>archives/sample-shelf/
  2010-09-24-Recording011.AVI</code></pre><p>The filename supplies <strong>24 September 2010</strong>. It supplies no time of day.</p>
</section>
<section class="example-step example-report" aria-labelledby="example-step-2">
<h2 id="example-step-2"><span>2 · Preview before writing</span> Check the name and the date source</h2>
<pre><code>mediatuna "./archives/sample-shelf" \
  --dry-run --output "./converted"</code></pre><p><strong>Planned destination:</strong><br><code>converted/2010-09-24-Recording011.mp4</code></p><p><strong>Date source:</strong> filename, date only. No clock time is invented. Dry-run writes no playback copy.</p>
</section>
<section class="example-step" aria-labelledby="example-step-3">
<h2 id="example-step-3"><span>3 · After you convert</span> Open the MP4 and keep the original</h2>
<pre><code>converted/
  2010-09-24-Recording011.mp4</code></pre><p>Try the 20-second sample first. Then run the conversion and check the playback copy.</p><p class="example-payoff">You can identify and play the recording without relying on the old AVI format.</p><p>A later run skips this destination if it already probes as usable.</p>
</section>
<p class="value-note">Illustrative file flow, not a conversion performed here. Conversion is lossy. The AVI stays unless you separately request and confirm deletion; keep a separate backup.</p>
<p class="example-links"><a href="/docs/archive-example/">Read the full archive walkthrough</a></p>
</figure></section>

## Choose the job

| You have | Use | What you get |
| --- | --- | --- |
| Older video or audio that is awkward to play | [Convert recordings](/install) | MP4 or MP3 playback copies with available dates and tags |
| A photo collection that is hard to browse | [Classify photos](https://github.com/Catalyst-Forge-LLC/mediatuna/blob/main/docs/photos.md) | Category sidecars and a local index/viewer, with originals left in place |

Photo classification is a separate checkout workflow. It needs the Python/CLIP setup and, for the optional vision pass, a local Ollama vision model. The npm video/audio conversion setup does not supply those components.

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
