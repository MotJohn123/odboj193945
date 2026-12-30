create or replace function public.get_private_content_state()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room_id uuid;
  v_role_id integer;
  v_personal_score integer;
  v_round_number integer;
  v_phase text;
  v_vote_choice text;
begin
  if auth.uid() is null then
    raise exception 'Chybí hráčská relace.';
  end if;

  select p.room_id into v_room_id
  from public.player_public p
  where p.user_id = auth.uid();
  if v_room_id is null then
    raise exception 'Hráč není připojen k místnosti.';
  end if;

  select p.role_id, p.personal_score into v_role_id, v_personal_score
  from public.player_private p
  where p.user_id = auth.uid();
  if not found then
    raise exception 'Soukromá karta hráče zatím není dostupná.';
  end if;

  select r.round_number, r.phase into v_round_number, v_phase
  from public.game_rooms r
  where r.id = v_room_id;

  select v.choice into v_vote_choice
  from public.game_votes v
  where v.user_id = auth.uid()
    and v.round_number = v_round_number;

  return pg_catalog.jsonb_build_object(
    'role_id', v_role_id,
    'personal_score', v_personal_score,
    'round_number', v_round_number,
    'phase', v_phase,
    'vote_choice', v_vote_choice
  );
end;
$$;

revoke all on function public.get_private_content_state() from public, anon, authenticated;
grant execute on function public.get_private_content_state() to authenticated;

notify pgrst, 'reload schema';
