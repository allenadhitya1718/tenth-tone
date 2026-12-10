-- ============================================================
-- 0180 - hashtags in clip captions are searchable (client item 12:
--        "hashtags don't appear when searching")
--
-- MUMBAI PROJECT ONLY (vfkwipvinmnybilcrdzr). Apply AFTER 0179.
-- Safe to re-run.
--
-- Why: hashtags / video_hashtags were only filled by sync_hashtags() on
-- public.videos (0025, 0086). New videos can no longer be posted (0168);
-- what people post now are live highlights and voice clips
-- (live_highlights, caption in `title`). So "#najran" in a clip's title
-- never reached the hashtags table: Search found nothing and the tag page
-- was empty.
--
-- What this adds:
--   highlight_hashtags  (highlight_id, tag): one row per tag in a clip's
--                       title, like video_hashtags for videos. Goes with the
--                       clip (ON DELETE CASCADE). created_at = the clip's
--                       post time, so a tag page can sort newest first.
--   sync_highlight_hashtags()
--                       trigger on live_highlights: re-reads the title on
--                       insert, delete and any change of title / is_hidden.
--                       Only visible clips (not is_hidden) are indexed; a
--                       deleted clip is a deleted row (there is no soft
--                       delete column), so its tags go with it.
--   recount_hashtags(tags[])
--                       usage_count = videos + clips carrying the tag, for
--                       just the tags that changed. sync_hashtags() (videos)
--                       now uses it too, so neither trigger overwrites the
--                       other's share of the count. (0086 recounted every tag
--                       on every video change, from video_hashtags only.)
--
-- Tags are read exactly as 0086 reads captions: lower-cased,
-- '#([^\s#]{1,60})', distinct per clip.
--
-- Stories are left out on purpose: they expire after 24 hours with no row
-- change to re-index on, most are for followers or close friends only, and
-- a tag page could not open them anyway. Counting them would make
-- usage_count point at things nobody can watch (the bug 0086 fixed for
-- drafts).
--
-- Reading: the join table is readable by everyone (like hashtags and
-- video_hashtags). It holds only ids of visible clips and tag names; the
-- clip itself is still fetched through live_highlights' own policy
-- (blocks, hidden), so a tag page never shows more than Explore does.
-- ============================================================

begin;

-- ---------- table ----------
create table if not exists public.highlight_hashtags (
  highlight_id uuid not null references public.live_highlights (id) on delete cascade,
  tag          text not null references public.hashtags (tag) on delete cascade,
  created_at   timestamptz not null default now(),
  primary key (highlight_id, tag)
);
create index if not exists idx_highlight_hashtags_tag on public.highlight_hashtags (tag, created_at desc);

alter table public.highlight_hashtags enable row level security;
revoke all on public.highlight_hashtags from anon, authenticated;
grant select on public.highlight_hashtags to anon, authenticated;

drop policy if exists "highlight_hashtags read" on public.highlight_hashtags;
create policy "highlight_hashtags read" on public.highlight_hashtags
  for select using (true);
-- No write policies: only the security definer trigger below writes.

-- ---------- tags in a caption ----------
create or replace function public.caption_hashtags(p_text text)
returns text[]
language sql
immutable
set search_path = public
as $fn$
  select coalesce(array_agg(distinct lower(m[1])), '{}'::text[])
    from regexp_matches(coalesce(p_text, ''), '#([^\s#]{1,60})', 'g') m;
$fn$;
grant execute on function public.caption_hashtags(text) to anon, authenticated;

-- ---------- exact counts for some tags ----------
create or replace function public.recount_hashtags(p_tags text[])
returns void
language sql
security definer
set search_path = public
as $fn$
  update public.hashtags h
     set usage_count = (select count(*) from public.video_hashtags vh where vh.tag = h.tag)
                     + (select count(*) from public.highlight_hashtags hh where hh.tag = h.tag),
         updated_at  = now()
   where h.tag = any (coalesce(p_tags, '{}'::text[]));
$fn$;
revoke all on function public.recount_hashtags(text[]) from public, anon, authenticated;

-- ---------- videos: same rule as 0086, count over both tables ----------
create or replace function public.sync_hashtags()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  t text;
  v_live boolean;
  v_tags text[] := '{}';
begin
  if tg_op in ('DELETE', 'UPDATE') then
    -- The tags this video carried, read from the caption: the join rows may
    -- already be gone (ON DELETE CASCADE runs first on a delete).
    v_tags := public.caption_hashtags(old.description);
    delete from public.video_hashtags where video_id = old.id;
  end if;

  if tg_op in ('INSERT', 'UPDATE') and new.description is not null then
    v_live := coalesce(new.is_draft, false) = false
          and coalesce(new.is_hidden, false) = false
          and coalesce(new.is_archived, false) = false
          and coalesce(new.privacy, 'public') = 'public';
    if v_live then
      foreach t in array public.caption_hashtags(new.description)
      loop
        insert into public.hashtags (tag, usage_count) values (t, 0)
          on conflict (tag) do nothing;
        insert into public.video_hashtags (video_id, tag) values (new.id, t)
          on conflict do nothing;
        v_tags := v_tags || t;
      end loop;
    end if;
  end if;

  perform public.recount_hashtags(v_tags);
  return null;
end;
$$;
revoke all on function public.sync_hashtags() from public, anon, authenticated;
-- Trigger itself unchanged (0086): after insert/delete/update of
-- description, is_draft, is_hidden, is_archived, privacy.

-- ---------- clips ----------
create or replace function public.sync_highlight_hashtags()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  t text;
  v_tags text[] := '{}';
begin
  if tg_op in ('DELETE', 'UPDATE') then
    v_tags := public.caption_hashtags(old.title);
    delete from public.highlight_hashtags where highlight_id = old.id;
  end if;

  if tg_op in ('INSERT', 'UPDATE') and not coalesce(new.is_hidden, false) then
    foreach t in array public.caption_hashtags(new.title)
    loop
      insert into public.hashtags (tag, usage_count) values (t, 0)
        on conflict (tag) do nothing;
      insert into public.highlight_hashtags (highlight_id, tag, created_at)
        values (new.id, t, new.created_at)
        on conflict do nothing;
      v_tags := v_tags || t;
    end loop;
  end if;

  perform public.recount_hashtags(v_tags);
  return null;
end;
$$;
revoke all on function public.sync_highlight_hashtags() from public, anon, authenticated;

drop trigger if exists tr_sync_highlight_hashtags on public.live_highlights;
create trigger tr_sync_highlight_hashtags
  after insert or delete or update of title, is_hidden
  on public.live_highlights
  for each row execute function public.sync_highlight_hashtags();

-- ---------- backfill ----------
-- Every visible clip's tags, then drop rows of clips that are hidden now
-- (only matters on a re-run), then exact counts for every tag.
insert into public.hashtags (tag, usage_count)
select distinct x.tag, 0
  from public.live_highlights h
 cross join lateral unnest(public.caption_hashtags(h.title)) as x(tag)
 where not h.is_hidden
on conflict (tag) do nothing;

insert into public.highlight_hashtags (highlight_id, tag, created_at)
select h.id, x.tag, h.created_at
  from public.live_highlights h
 cross join lateral unnest(public.caption_hashtags(h.title)) as x(tag)
 where not h.is_hidden
on conflict do nothing;

delete from public.highlight_hashtags hh
 using public.live_highlights h
 where h.id = hh.highlight_id
   and (h.is_hidden or not (hh.tag = any (public.caption_hashtags(h.title))));

select public.recount_hashtags(array(select tag from public.hashtags));

commit;
