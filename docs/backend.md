# Backend: edge functions and the community pool

## Edge functions

Deploy them yourself with the Supabase CLI; don't hand the owner a file to paste into the dashboard.

- **Check before deploying:** `/opt/homebrew/bin/deno check supabase/functions/<name>/index.ts` (Deno isn't on the
  shell's PATH). A deploy goes live for every visitor at once, so deploy only a change that's committed and checked.
- **Deploy:** `supabase functions deploy <name> --project-ref qvsoxqeuvpnryitechsf --no-verify-jwt`. Every function
  here has JWT verification off. Then watch its logs or make one test request. The CLI is at
  `/opt/homebrew/bin/supabase`, logged in as the owner; its "Docker is not running" warning doesn't matter for a deploy.
- **`artist-image` is deployed as `smooth-endpoint`:** `supabase functions deploy smooth-endpoint` (the
  `[functions.smooth-endpoint]` entry in `supabase/config.toml` points at the `artist-image` folder). A deployed
  function can't be renamed. Read `docs/pictures.md` before deploying it.
- **Secrets** (`LASTFM_API_KEY`, `GENRES_WORKER_KEY`, `PICTURES_WORKER_KEY`, the Spotify credentials) stay in the
  dashboard; never print them.

## Community pool

- **Supabase project `qvsoxqeuvpnryitechsf`.** The publishable key in `js/config.js` is meant to be public.
- **Kept awake** by `.github/workflows/keepalive.yml`, one tiny read twice a week: free projects pause after 7 days
  idle. Runs only from `main` on GitHub; run it by hand from the Actions tab.
- **The browser can only call these functions:** `submit_summary`, `delete_summary`, `is_shared`, `community_stats`
  and `artist_ranks`, plus the feedback ones (`submit_feedback`, `my_replies`, `dismiss_reply`, and `list_feedback`,
  `set_feedback_done`, `delete_feedback`, `reply_feedback`, which need the owner's admin key). RLS is on with no
  policies, so direct table access is refused.
- **Replies to feedback:** a request carries a random token its device keeps (`feedback-asker` in localStorage), stored
  hashed. The owner replies from the inbox (`#inbox`); the asker sees the reply in a dialog on every visit from that
  device until they close it. Requests sent before this have no token and can't be replied to.
- **Schema changes:** add them to `supabase/schema.sql` so it stays safe to re-run, and apply just the change with
  `supabase db query --linked --project-ref qvsoxqeuvpnryitechsf -f <file>.sql`, in a `begin; … commit;`.
- **The shared summary** (`summary.js`) holds totals, the top 500 artists and tracks with hours, and the 168-cell
  clock. Nothing else leaves the browser.
- **Submission key** (`summary.js` explains them): a full export's is a hash of its first 200 plays with their IP
  addresses and shuffle flags (`parseworker.js` `contentKey`), which the sample data doesn't have, so the same on any
  device and unguessable from the plays; an account export's is random, kept on the device (`store.js` `deviceKey`).
  Saved with the plays. Re-sharing replaces the summary, and only the key's holder can remove it. The old key (the
  first 200 plays alone, which the public sample reproduces for the owner) is moved off whenever files are read
  (`main.js` `reshare`, which also re-shares a shared summary from newly read files); the server can't tell the two apart.
- **Minimum crowd of 5:** nothing is shown below 5 contributors, and an artist or track appears only once 5
  contributors have it.
- **Known gap:** there's no rate limiting or bot check. Cloudflare Turnstile is the plan if spam shows up.
- **Fake data:** `python3 dev/seed_community.py seed|cleanup` adds or removes 12 fake contributors (keys from
  `"synthetic-test-<i>"`). `cleanup` never touches real submissions.
