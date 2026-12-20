# Product todos

- [ ] **NEXT: dragging the period is laggy** (the owner's top priority, Dec 2026). Every graph now moves the right way, but
  the drag still feels heavy in real Brave on the owner's Mac (live site too). Measured so far (headless, loaded Mac): most
  thumbnail cost is ECharts `setOption` in the Top … View and Hours tiles (46–134 ms a paint); proposed fix, not built: slide
  their time axis during a drag instead of rebuilding their series, as the Every month and Rank race tiles now do. Then
  Discovery's per-frame slide (what holds the bar back with it open) and Every month's ~5 ms a frame. Measure with
  `motion_check.py` `hand` drags, `--throttle 4` (closer to what the owner feels) and back-to-back runs against main.

- [ ] **Personalized share cards.** Let someone turn a selected artist, song, or listening period into a poster they would want to post. Show the music, one meaningful number, and the date range. Keep the existing graph download available.
- [ ] **Give the music more room.** Move the feedback invitation to a quiet help or footer link and put the community invitation in the Community tab. Keep sharing opt-in and show what gets sent before someone agrees. *(Started: the landing page's checkbox is now a card on the Community tab, with a preview of what's sent. Still to do: the top bar's "Share with the community" button and the feedback invitation.)*
- [ ] **Invite contributions.** Add a `CONTRIBUTING.md` and a call for contributions in `README.md`: people make their own graphs and send PRs, or ask for one through "Missing something?" (that form is the suggest-a-graph button; don't add another). *(Asked 2026-11-22, not started.)*
- [ ] **Community charts need 10 people, not 5.** Raise `min_crowd` and the literal `>= 5` for listeners in `supabase/schema.sql` (the page text reads `minCrowd`, so it follows). Ask first whether the per-artist `having count(*) >= min_crowd` floor should also become 10 or stay a separate privacy floor. A schema change needs a deploy (`docs/backend.md`).
- [ ] **Shows view (later).** Podcasts by show and episode, audiobooks by title, from the extended export's `episode_show_name`, `episode_name`, `audiobook_title`, `audiobook_chapter_title` and the account export's `StreamingHistory_podcast_*.json`. Today the page only says how many podcast and audiobook hours were left out. It's a new view, so propose a plan first.

- [ ] **Skips and picks: separate how a play started from how it ended.** An outside review (Dec 2026) noted the bar stacks
  "picked", "played through" and "skipped" as if exclusive, though picked/next is how a play began and skipped/played
  through is how it ended, and the segment widths don't match the percentages shown. Redesign pending the owner's go-ahead.
- [ ] **Inside your top: a round chart.** Its wedges reach a rectangular edge, so equal shares look unequal by direction.
  A circle fixes it but changes the look; pending the owner's go-ahead.

## Known bugs

- [ ] A history shorter than "Days per slice" leaves Top … View and Hours per week blank with no note (`agg.rolling` gives no points).
- [ ] 3M/6M stepping drifts a few days when a window ends on the 29th–31st (adding months spills over, `js/period.js`).

## Decided, don't re-propose

- **A data table per graph** (asked for by the Dec 2026 outside review for five graphs): skipped.
- **Shorter or simpler transitions** (same review): rejected; smooth motion is the point, and reduced motion is already honored.
- The Dec 2026 outside review came from a weak model: its observations were often right but its diagnoses sometimes wrong. Verify before acting on its kind.

- **Deezer picture fallback:** built, then dropped. Its terms forbid stored copies, unapproved apps and association with another company's trademark.
