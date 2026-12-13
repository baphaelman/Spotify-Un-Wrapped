# Landing page plan: Time Machine

The chosen design is [time-machine.html](time-machine.html). It's a dark panel where you drag through one listener's
history month by month and watch their top artist change, with a button that opens that month in the real sample.
This plan turns it into the site's first screen.

## What the visitor sees, top to bottom

1. **The Time Machine.** The headline, the month strip you can drag, and a readout under it (hours that month, the
   top artist, that artist's hours). The copy says plainly that this is a sample: e.g. "One listener, month by
   month. Where were they in September 2021?"
2. **"Now see yours"**, three short steps, always visible (today they're folded away under "How do I get my data?"):
   request the export on Spotify, wait for the email (it can take a few days), drop the zip here. The drop zone
   sits right under step 3.
3. **"Not yet? Explore this whole history"**, which replaces "Try it with sample data" and opens the sample.

## How it behaves

- **The month strip starts mid-2019,** where the sample's listening really begins. The nearly empty 2018 months go.
- **It moves like the rest of the site.** The picked month's color glides from bar to bar, the hours count up or
  down, and the artist name crossfades. Nothing jumps. It's dragged with a finger on phones too.
- **It follows the site's look:** the palette and the light/dark theme, using the same colors as the charts.
- **"Explore this month" opens the sample on that month right on the page,** without a reload, landing on
  "Inside your top…". The link the prototype uses for this already works on the live site.
- **It loads instantly.** The months are saved in advance as a small file (a few KB) made from the sample, so the
  first screen doesn't wait for the full sample history.
- **No artist pictures in the strip.** Dragging through 90 months would fetch dozens of pictures from Spotify per
  visitor, which is the kind of burst that gets the app locked out. A later option: look the pictures up once when
  building the site and keep them with the months file.
- **Returning visitors skip it,** as now: anyone whose plays are remembered on their device goes straight to their
  dashboard.

## What stays the same

The drop zone, file reading, the sample and the dashboard. The "Use my files" link in the prototype's header goes,
since the page itself is where you drop your files.

## Steps

1. Make the months file from the sample, using a small script so it can be remade whenever the sample changes.
2. Build the Time Machine at the top of the landing section in the site's own style and motion, light and dark.
3. Rewrite the "get your data" steps and the sample button around it.
4. Make "Explore this month" open the sample on that month without a reload.
5. Check on a phone-sized screen, run the motion check on the drag, update the README's intro, and make sure the
   deploy check still passes.

One session should be enough. Use Opus, since most of the work is motion and feel.

## Decisions for the owner

- **Community checkbox:** keep the "add my summary to the community pool" checkbox on the landing page, or move it to
  the Community tab (the second item in `TODO.md`)? Recommended: move it, so the landing page is only the Time
  Machine and the drop zone.
- **Theme:** follow light/dark like the rest of the site (recommended), or keep the Time Machine always dark as in
  the prototype?
- **Headline:** keep "Where were you in …?" (more personal, but it's someone else's data), or "Where were they in …?"
  (more accurate)?
