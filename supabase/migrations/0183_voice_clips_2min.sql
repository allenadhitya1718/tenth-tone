-- 0183: voice clips are 2 minutes at most (client, Dec 2026), like live
-- highlights. The app records up to 2:00 since 3 Dec; the server still took
-- 5 minutes. No existing voice clip is longer than 2:00 (checked 10 Dec 2026).

alter table public.live_highlights drop constraint if exists live_highlights_duration_ms_check;
alter table public.live_highlights
  add constraint live_highlights_duration_ms_check check (
    duration_ms >= 5000
    and ((kind = 'live' and duration_ms <= 121000) or (kind = 'voice' and duration_ms <= 121000))
  );

CREATE OR REPLACE FUNCTION public.create_voice_clip(p_audio_url text, p_title text, p_duration_ms integer, p_cover_url text DEFAULT NULL::text)
 RETURNS live_highlights
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_me     uuid := auth.uid();
  v_avatar text;
  v_cover  text := nullif(btrim(coalesce(p_cover_url, '')), '');
  v_title  text := nullif(btrim(coalesce(p_title, '')), '');
  v_count  integer;
  v_row    public.live_highlights;
begin
  if v_me is null then
    raise exception 'not_signed_in' using errcode = '42501';
  end if;
  if p_duration_ms is null or p_duration_ms < 5000 or p_duration_ms > 121000 then
    raise exception 'bad_duration' using errcode = '22023';
  end if;
  if v_title is not null and char_length(v_title) > 150 then
    raise exception 'title_too_long' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.media_objects m
     where m.user_id = v_me and m.status = 'stored'
       and m.content_type like 'audio/%'
       and right(p_audio_url, char_length(m.key) + 1) = '/' || m.key
  ) then
    raise exception 'audio_not_uploaded' using errcode = '42501';
  end if;

  select avatar_url into v_avatar from public.profiles where id = v_me;
  if v_cover is not null
     and v_cover is distinct from v_avatar
     and not exists (
       select 1 from public.media_objects m
        where m.user_id = v_me and m.status = 'stored'
          and m.content_type like 'image/%'
          and right(v_cover, char_length(m.key) + 1) = '/' || m.key
     ) then
    raise exception 'cover_not_uploaded' using errcode = '42501';
  end if;

  select count(*) into v_count from public.live_highlights
   where host_id = v_me and created_at > now() - interval '1 day';
  if v_count >= 30 then
    raise exception 'highlight_limit_day' using errcode = '23514';
  end if;

  insert into public.live_highlights (kind, live_id, host_id, title, audio_url, cover_url, duration_ms, start_ms)
  values ('voice', null, v_me, v_title, p_audio_url, coalesce(v_cover, nullif(v_avatar, '')), p_duration_ms, 0)
  returning * into v_row;
  return v_row;
end;
$function$;
