-- Community pool for Spotify (Un)Wrapped.
-- Paste into Supabase → SQL Editor → Run. Safe to re-run.
--
-- The browser never touches these tables directly (RLS on, no policies).
-- Everything goes through the security-definer functions at the bottom, which validate
-- input and only ever return aggregates over at least MIN_CROWD (5) contributors.
--
-- A submission is identified by a key the browser derives from the user's own plays
-- (SHA-256 of their first 200 plays). Only someone holding the data can produce it, so it
-- doubles as the "password" for replacing or deleting a submission. We store a hash of it.

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.submissions (
  key_hash      text primary key,
  hours         numeric not null,
  plays         integer not null,
  active_days   integer not null,
  artists_count integer not null,
  tracks_count  integer not null,
  clock         numeric[] not null,  -- 168 values: weekday (Mon=0) * 24 + hour, in hours
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table if not exists public.submission_artists (
  key_hash text not null references public.submissions on delete cascade,
  artist   text not null,
  hours    numeric not null,
  primary key (key_hash, artist)
);
create index if not exists submission_artists_artist on public.submission_artists (artist);

create table if not exists public.submission_tracks (
  key_hash text not null references public.submissions on delete cascade,
  track    text not null,
  artist   text not null,
  hours    numeric not null,
  primary key (key_hash, track, artist)
);
create index if not exists submission_tracks_track on public.submission_tracks (track, artist);

alter table public.submissions enable row level security;
alter table public.submission_artists enable row level security;
alter table public.submission_tracks enable row level security;
revoke all on public.submissions, public.submission_artists, public.submission_tracks from anon, authenticated;

create or replace function public._key_hash(p_key text) returns text
language sql immutable set search_path = public as $$
  select encode(extensions.digest(p_key, 'sha256'), 'hex')
$$;
revoke execute on function public._key_hash(text) from public, anon, authenticated;

-- ---------- Write ----------

-- p_summary: { v: 1, hours, plays, activeDays, artistsCount, tracksCount,
--              clock: [168 numbers], artists: [[name, hours]...], tracks: [[name, artist, hours]...] }
create or replace function public.submit_summary(p_key text, p_summary jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  k text;
  s jsonb := p_summary;
begin
  if p_key !~ '^[0-9a-f]{64}$' then raise exception 'invalid key'; end if;
  if octet_length(s::text) > 300000 then raise exception 'summary too large'; end if;
  if not coalesce(
       (s->>'v') = '1'
       and jsonb_typeof(s->'artists') = 'array' and jsonb_array_length(s->'artists') <= 500
       and jsonb_typeof(s->'tracks') = 'array' and jsonb_array_length(s->'tracks') <= 500
       and jsonb_typeof(s->'clock') = 'array' and jsonb_array_length(s->'clock') = 168
       and (s->>'hours')::numeric between 0 and 200000
       and (s->>'plays')::int between 0 and 10000000, false)
  then
    raise exception 'invalid summary';
  end if;

  k := _key_hash(p_key);
  delete from submissions where key_hash = k;  -- re-uploads replace, never double-count

  -- Casts below raise on malformed entries, which rolls back the whole submission
  insert into submissions (key_hash, hours, plays, active_days, artists_count, tracks_count, clock)
  values (
    k,
    (s->>'hours')::numeric,
    (s->>'plays')::int,
    (s->>'activeDays')::int,
    (s->>'artistsCount')::int,
    (s->>'tracksCount')::int,
    (select array_agg(greatest(v::numeric, 0) order by i) from jsonb_array_elements_text(s->'clock') with ordinality c(v, i))
  );

  insert into submission_artists (key_hash, artist, hours)
  select k, left(a->>0, 300), greatest((a->>1)::numeric, 0)
  from jsonb_array_elements(s->'artists') a
  where coalesce(a->>0, '') <> ''
  on conflict do nothing;

  insert into submission_tracks (key_hash, track, artist, hours)
  select k, left(t->>0, 300), left(t->>1, 300), greatest((t->>2)::numeric, 0)
  from jsonb_array_elements(s->'tracks') t
  where coalesce(t->>0, '') <> '' and coalesce(t->>1, '') <> ''
  on conflict do nothing;
end $$;

create or replace function public.delete_summary(p_key text)
returns void language sql security definer set search_path = public as $$
  delete from submissions where key_hash = _key_hash(p_key)
$$;

create or replace function public.is_shared(p_key text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from submissions where key_hash = _key_hash(p_key))
$$;

-- ---------- Read (aggregates only) ----------

create or replace function public.community_stats()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  min_crowd constant int := 5;
  n int;
begin
  select count(*) into n from submissions;
  if n < min_crowd then
    return jsonb_build_object('contributors', n, 'minCrowd', min_crowd);
  end if;

  return jsonb_build_object(
    'contributors', n,
    'minCrowd', min_crowd,
    'totalHours', (select round(sum(hours)) from submissions),
    'hours', (select jsonb_agg(round(hours) order by hours) from submissions),
    'artistCounts', (select jsonb_agg(artists_count order by artists_count) from submissions),
    -- Average of each person's clock normalized to sum 1, so heavy listeners don't dominate
    'clock', (
      select jsonb_agg(round(v, 5) order by i) from (
        select u.i, avg(u.c / nullif(t.total, 0)) as v
        from submissions s
        cross join lateral (select sum(x) as total from unnest(s.clock) x) t
        cross join lateral unnest(s.clock) with ordinality u(c, i)
        group by u.i
      ) q
    ),
    'topArtists', (
      select coalesce(jsonb_agg(jsonb_build_object('artist', artist, 'listeners', listeners, 'hours', round(hours))
                                order by listeners desc, hours desc), '[]'::jsonb)
      from (
        select artist, count(*) as listeners, sum(hours) as hours
        from submission_artists group by artist
        having count(*) >= min_crowd
        order by listeners desc, hours desc limit 50
      ) q
    ),
    'topTracks', (
      select coalesce(jsonb_agg(jsonb_build_object('track', track, 'artist', artist, 'listeners', listeners, 'hours', round(hours))
                                order by listeners desc, hours desc), '[]'::jsonb)
      from (
        select track, artist, count(*) as listeners, sum(hours) as hours
        from submission_tracks group by track, artist
        having count(*) >= min_crowd
        order by listeners desc, hours desc limit 50
      ) q
    )
  );
end $$;

-- For each of the caller's artists (up to 50): how many contributors listen to them, and how many
-- of those listened more than the caller. Hidden (null) below the minimum crowd.
create or replace function public.artist_ranks(p_artists text[], p_hours numeric[])
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'artist', q.artist,
           'listeners', case when q.listeners >= 5 then q.listeners end,
           'above', case when q.listeners >= 5 then q.above end)
         order by q.ord), '[]'::jsonb)
  from (
    select u.artist, u.ord,
           count(sa.key_hash) as listeners,
           count(sa.key_hash) filter (where sa.hours > u.hours) as above
    from unnest(p_artists[1:50], p_hours[1:50]) with ordinality u(artist, hours, ord)
    left join submission_artists sa on sa.artist = u.artist
    group by u.artist, u.ord, u.hours
  ) q
$$;

grant execute on function public.submit_summary(text, jsonb) to anon, authenticated;
grant execute on function public.delete_summary(text) to anon, authenticated;
grant execute on function public.is_shared(text) to anon, authenticated;
grant execute on function public.community_stats() to anon, authenticated;
grant execute on function public.artist_ranks(text[], numeric[]) to anon, authenticated;

-- ---------- Feedback ("Missing something?") ----------
-- Anyone can submit a request. Only someone with the admin passphrase can read or manage them.
-- Set the passphrase once, here in the SQL editor (pick a long one; it's stored hashed):
--   insert into public.admin_secret (id, key_hash) values (true, public._key_hash('your passphrase'))
--   on conflict (id) do update set key_hash = excluded.key_hash;

create table if not exists public.feedback (
  id         bigint generated always as identity primary key,
  message    text not null,
  contact    text,
  done       boolean not null default false,
  created_at timestamptz not null default now()
);
create table if not exists public.admin_secret (
  id       boolean primary key default true check (id),
  key_hash text not null
);
-- Replies: the owner answers in the inbox, and the asker sees it next time they open the site on the device they
-- asked from, until they close it (feedback.js). The device is known only by a random token it keeps, stored hashed.
alter table public.feedback add column if not exists asker_hash text;
alter table public.feedback add column if not exists reply text;
alter table public.feedback add column if not exists replied_at timestamptz;
alter table public.feedback add column if not exists reply_seen boolean not null default false;
create index if not exists feedback_asker on public.feedback (asker_hash) where asker_hash is not null;
alter table public.feedback enable row level security;
alter table public.admin_secret enable row level security;
revoke all on public.feedback, public.admin_secret from anon, authenticated;

create or replace function public._is_admin(p_admin text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from admin_secret where key_hash = _key_hash(p_admin))
$$;
revoke execute on function public._is_admin(text) from public, anon, authenticated;

-- Wrong passphrases: after 10 in an hour (from anyone) the inbox's functions refuse every passphrase until the hour's
-- out, so it can't be guessed. To let yourself back in sooner: delete from public.admin_failures;
-- Those functions answer a refusal with {"error": ...} rather than raising, as raising would undo the record of it
-- (api.js turns it back into an error).
create table if not exists public.admin_failures (at timestamptz not null default now());
alter table public.admin_failures enable row level security;
revoke all on public.admin_failures from anon, authenticated;

-- Why p_admin may not use the inbox (recording it if wrong), or null if it may
create or replace function public._admin_denied(p_admin text) returns text
language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from admin_failures where at > now() - interval '1 hour') >= 10 then
    return 'too many wrong passphrases, try again in an hour';
  end if;
  if _is_admin(p_admin) then return null; end if;
  delete from admin_failures where at < now() - interval '1 day';
  insert into admin_failures default values;
  return 'wrong passphrase';
end $$;
revoke execute on function public._admin_denied(text) from public, anon, authenticated;

drop function if exists public.submit_feedback(text, text); -- (before the asker's token)
create or replace function public.submit_feedback(p_message text, p_contact text default null, p_asker text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  p_message := btrim(coalesce(p_message, ''));
  if p_message = '' or length(p_message) > 2000 then raise exception 'invalid message'; end if;
  -- Crude spam brake until there's a real bot check: at most 30 requests an hour, sitewide
  if (select count(*) from feedback where created_at > now() - interval '1 hour') >= 30 then
    raise exception 'too many requests right now, try again later';
  end if;
  insert into feedback (message, contact, asker_hash) values (
    p_message,
    nullif(left(btrim(coalesce(p_contact, '')), 200), ''),
    case when length(p_asker) between 32 and 128 then _key_hash(p_asker) end
  );
end $$;

create or replace function public.list_feedback(p_admin text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare denied text := _admin_denied(p_admin);
begin
  if denied is not null then return jsonb_build_object('error', denied); end if;
  return coalesce((select jsonb_agg(to_jsonb(f) order by f.done, f.created_at desc) from feedback f), '[]'::jsonb);
end $$;

drop function if exists public.set_feedback_done(text, bigint, boolean); -- (returned void before the lockout)
create function public.set_feedback_done(p_admin text, p_id bigint, p_done boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare denied text := _admin_denied(p_admin);
begin
  if denied is not null then return jsonb_build_object('error', denied); end if;
  update feedback set done = p_done where id = p_id;
  return null;
end $$;

drop function if exists public.delete_feedback(text, bigint); -- (returned void before the lockout)
create function public.delete_feedback(p_admin text, p_id bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare denied text := _admin_denied(p_admin);
begin
  if denied is not null then return jsonb_build_object('error', denied); end if;
  delete from feedback where id = p_id;
  return null;
end $$;

-- The owner's reply (empty takes it back); the asker sees it again even if they'd closed an earlier one
drop function if exists public.reply_feedback(text, bigint, text); -- (returned void before the lockout)
create function public.reply_feedback(p_admin text, p_id bigint, p_reply text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare denied text := _admin_denied(p_admin);
begin
  if denied is not null then return jsonb_build_object('error', denied); end if;
  p_reply := nullif(btrim(coalesce(p_reply, '')), '');
  if length(p_reply) > 4000 then raise exception 'reply too long'; end if;
  update feedback set reply = p_reply, replied_at = case when p_reply is null then null else now() end, reply_seen = false
  where id = p_id;
  return null;
end $$;

-- The asker's replies they haven't closed yet, oldest first
create or replace function public.my_replies(p_asker text)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'message', message, 'reply', reply, 'replied_at', replied_at)
    order by replied_at), '[]'::jsonb)
  from feedback where asker_hash = _key_hash(p_asker) and reply is not null and not reply_seen
$$;

create or replace function public.dismiss_reply(p_asker text, p_id bigint)
returns void language sql security definer set search_path = public as $$
  update feedback set reply_seen = true where id = p_id and asker_hash = _key_hash(p_asker)
$$;

grant execute on function public.submit_feedback(text, text, text) to anon, authenticated;
grant execute on function public.reply_feedback(text, bigint, text) to anon, authenticated;
grant execute on function public.my_replies(text) to anon, authenticated;
grant execute on function public.dismiss_reply(text, bigint) to anon, authenticated;
grant execute on function public.list_feedback(text) to anon, authenticated;
grant execute on function public.set_feedback_done(text, bigint, boolean) to anon, authenticated;
grant execute on function public.delete_feedback(text, bigint) to anon, authenticated;

-- ---------- Genres (docs/genres.md) ----------
-- Each artist's genres, looked up once (MusicBrainz, else Last.fm) and kept for everyone. Only the `genres` edge
-- function reads and writes it, with the service role; the browser never touches it (RLS on, no policies).
create table if not exists public.artist_genres (
  name_key   text primary key,          -- the artist's name, normalized (lowercase, no accents or punctuation)
  name       text not null,             -- as the export spells it
  mbid       text,                      -- MusicBrainz artist ID, when found there
  genres     jsonb not null default '[]', -- [[genre, votes], ...], most votes first; only MusicBrainz's genre list
  source     text not null check (source in ('musicbrainz', 'lastfm', 'none')),
  fetched_at timestamptz not null default now()
);
alter table public.artist_genres enable row level security;
-- Newer projects don't grant new tables to the function's role on their own
grant select, insert, update on public.artist_genres to service_role;

-- The artists asked about that the table doesn't know yet. The `genres` function adds to it when the page asks, and
-- works through it once a minute (pg_cron, docs/genres.md), so every name asked about is looked up even after its
-- visitor has left. The names someone is asking about right now come first (`wanted_at`, to the minute, newest
-- first), in the order that page sent them (`rank`: the period on screen first).
create table if not exists public.genre_queue (
  name_key      text primary key,
  name          text not null,
  track         text not null default '',   -- their most-played title, which tells namesakes apart
  rank          integer not null default 0,
  wanted_at     timestamptz not null default date_trunc('minute', now()),
  attempts      integer not null default 0, -- lookups that failed; after 5 it's stored as found nowhere
  next_try_at   timestamptz not null default now(),
  claimed_until timestamptz                 -- a worker is looking it up until then
);
create index if not exists genre_queue_order on public.genre_queue (wanted_at desc, rank);
alter table public.genre_queue enable row level security;
grant select, insert, update, delete on public.genre_queue to service_role;

-- p_artists: [{key, name, track, rank}, ...], each key once. Asking again moves a name to the front. Past 20,000
-- waiting names nothing new is added (anyone can ask, so this caps what a flood can queue).
create or replace function public.genre_enqueue(p_artists jsonb)
returns void language plpgsql set search_path = public as $$
declare
  room boolean := (select count(*) < 20000 from genre_queue);
begin
  insert into genre_queue (name_key, name, track, rank, wanted_at)
  select a->>'key', left(a->>'name', 300), left(coalesce(a->>'track', ''), 300), coalesce((a->>'rank')::int, 0),
         date_trunc('minute', now())
  from jsonb_array_elements(p_artists) as t(a)
  where coalesce(a->>'key', '') <> ''
    and (room or exists (select 1 from genre_queue q where q.name_key = a->>'key'))
  on conflict (name_key) do update set
    wanted_at = excluded.wanted_at,
    rank = excluded.rank,
    track = case when genre_queue.track = '' then excluded.track else genre_queue.track end;
end $$;

-- Takes up to p_n names for a worker for two minutes, front of the queue first; two workers never get the same one
create or replace function public.genre_claim(p_n integer)
returns setof public.genre_queue language sql set search_path = public as $$
  update genre_queue q set claimed_until = now() + interval '2 minutes'
  where q.name_key in (
    select name_key from genre_queue
    where next_try_at <= now() and (claimed_until is null or claimed_until < now())
    order by wanted_at desc, rank
    limit least(p_n, 50)
    for update skip locked
  )
  returning q.*
$$;
revoke execute on function public.genre_enqueue(jsonb), public.genre_claim(integer) from public, anon, authenticated;
grant execute on function public.genre_enqueue(jsonb), public.genre_claim(integer) to service_role;

-- ---------- Pictures (js/covers.js, supabase/functions/artist-image) ----------
-- Each picture, looked up once on Spotify and kept for everyone. Only the `smooth-endpoint` function reads and
-- writes these, with the service role (RLS on, no policies). The key is covers.js's: "<kind>:<first track ID>".
create table if not exists public.pictures (
  key        text primary key,
  image      text not null default '',  -- '' when Spotify has none (asked again after 30 days)
  from_kind  text not null default '' check (from_kind in ('artist', 'album', '')),
  fetched_at timestamptz not null default now()
);
alter table public.pictures enable row level security;
grant select, insert, update on public.pictures to service_role;

-- Pictures asked for that the table doesn't know yet and this minute's allowance couldn't cover. The function's
-- worker (pg_cron, once a minute) works through it, so each is looked up even after its visitor has left. The ones
-- asked for most recently come first.
create table if not exists public.picture_queue (
  key           text primary key,
  kind          text not null check (kind in ('artist', 'album')),
  name          text not null default '',
  album         text not null default '',
  tracks        text not null,               -- up to five track IDs, comma-separated
  wanted_at     timestamptz not null default now(),
  attempts      integer not null default 0,  -- lookups that failed; after 5 it's stored as found nowhere
  next_try_at   timestamptz not null default now(),
  claimed_until timestamptz
);
create index if not exists picture_queue_order on public.picture_queue (wanted_at desc);
alter table public.picture_queue enable row level security;
grant select, insert, update, delete on public.picture_queue to service_role;

-- One allowance of Spotify lookups a minute, shared by every visitor and the worker, and Spotify's lockout
-- (busy_until), so no instance of the function calls Spotify while another has been told to wait.
create table if not exists public.picture_budget (
  id         integer primary key default 1 check (id = 1),
  minute     timestamptz not null default date_trunc('minute', now()),
  used       integer not null default 0,
  busy_until timestamptz not null default '-infinity'
);
alter table public.picture_budget enable row level security;
grant select, insert, update on public.picture_budget to service_role;
insert into public.picture_budget default values on conflict do nothing;

-- Takes one lookup from this minute's p_max: 0 when it's taken, else the seconds until one may be
create or replace function public.picture_spend(p_max integer)
returns integer language plpgsql set search_path = public as $$
declare
  b picture_budget;
  now_min timestamptz := date_trunc('minute', now());
begin
  select * into b from picture_budget where id = 1 for update;
  if b.busy_until > now() then
    return ceil(extract(epoch from b.busy_until - now()))::int;
  end if;
  if b.minute = now_min and b.used >= p_max then
    return greatest(1, ceil(extract(epoch from now_min + interval '1 minute' - now()))::int);
  end if;
  update picture_budget set minute = now_min, used = case when b.minute = now_min then b.used + 1 else 1 end
  where id = 1;
  return 0;
end $$;

-- Spotify said to wait p_seconds
create or replace function public.picture_busy(p_seconds integer)
returns void language sql set search_path = public as $$
  update picture_budget set busy_until = greatest(busy_until, now() + make_interval(secs => p_seconds)) where id = 1
$$;

-- Asking again moves a picture to the front. Past 20,000 waiting nothing new is added (anyone can ask).
create or replace function public.picture_enqueue(p_key text, p_kind text, p_name text, p_album text, p_tracks text)
returns void language sql set search_path = public as $$
  insert into picture_queue (key, kind, name, album, tracks)
  select p_key, p_kind, left(p_name, 300), left(p_album, 300), left(p_tracks, 120)
  where (select count(*) < 20000 from picture_queue) or exists (select 1 from picture_queue where key = p_key)
  on conflict (key) do update set wanted_at = now()
$$;

-- Takes the front picture for a worker for two minutes; two workers never get the same one
create or replace function public.picture_claim()
returns setof public.picture_queue language sql set search_path = public as $$
  update picture_queue q set claimed_until = now() + interval '2 minutes'
  where q.key in (
    select key from picture_queue
    where next_try_at <= now() and (claimed_until is null or claimed_until < now())
    order by wanted_at desc
    limit 1
    for update skip locked
  )
  returning q.*
$$;
revoke execute on function public.picture_spend(integer), public.picture_busy(integer),
  public.picture_enqueue(text, text, text, text, text), public.picture_claim() from public, anon, authenticated;
grant execute on function public.picture_spend(integer), public.picture_busy(integer),
  public.picture_enqueue(text, text, text, text, text), public.picture_claim() to service_role;
