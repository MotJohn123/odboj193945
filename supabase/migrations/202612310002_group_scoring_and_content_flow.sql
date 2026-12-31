alter table public.game_cells
  add column if not exists score_points integer not null default 0;

alter table public.game_rooms
  alter column phase_durations set default
    '{"intro":180,"round1":{"reading":60,"discussion":120,"voting":60,"result":60},"round":{"reading":60,"discussion":150,"voting":60,"result":90}}'::jsonb;

drop function if exists public.submit_vote(text, text, text);
alter table public.game_votes drop column if exists reason_label;
create function public.submit_vote(p_choice text, p_reflection text default '')
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare room_row public.game_rooms;
declare own_player public.player_public;
declare own_role integer;
begin
  p_reflection := coalesce(p_reflection, '');
  select * into own_player from public.player_public where user_id = auth.uid();
  select * into room_row from public.game_rooms where id = own_player.room_id;
  if room_row.phase <> 'voting' or room_row.phase_ends_at <= now() then
    raise exception 'Hlasování už skončilo.';
  end if;
  if not exists (
    select 1 from public.game_cells
    where id = own_player.cell_id and agreed_choice is not null
  ) then
    raise exception 'Buňka nejdřív musí zapsat domluvenou volbu.';
  end if;
  if p_choice is null or p_choice not in ('A','B','C') then
    raise exception 'Vyber platnou volbu.';
  end if;
  if room_row.round_number = 3 and (char_length(trim(p_reflection)) < 1 or char_length(trim(p_reflection)) > 80) then
    raise exception 'Ve 3. kole napiš jednu větu o délce 1–80 znaků.';
  end if;
  if room_row.round_number <> 3 and p_reflection <> '' then
    raise exception 'Text je povolen pouze ve 3. kole.';
  end if;
  select role_id into own_role from public.player_private where user_id = auth.uid();
  if own_role is null then raise exception 'Učitel ještě nepřiřadil tvoji roli.'; end if;

  insert into public.game_votes (user_id, room_id, cell_id, round_number, choice, reflection)
  values (auth.uid(), own_player.room_id, own_player.cell_id, room_row.round_number, p_choice, trim(p_reflection))
  on conflict (user_id, round_number) do update set
    choice = excluded.choice,
    reflection = excluded.reflection,
    submitted_at = now();
  return jsonb_build_object('saved', true);
end;
$$;
revoke all on function public.submit_vote(text, text) from public;
grant execute on function public.submit_vote(text, text) to authenticated;

create or replace function public.score_cell_metrics(p_metrics jsonb)
returns integer
language sql
immutable
set search_path = public
as $$
  select coalesce(sum(case
    when value::integer = 0 then -2
    when value::integer <= 3 then -1
    when value::integer >= 9 then 2
    when value::integer >= 6 then 1
    else 0
  end), 0)::integer
  from jsonb_each_text(p_metrics);
$$;
revoke all on function public.score_cell_metrics(jsonb) from public, anon, authenticated;

update public.game_cells cell set score_points = coalesce((
  select sum(public.score_cell_metrics(
    case when turn.round_number = 1 then
      '{"Utajení":5,"Spojení":5,"Morálka":5,"Bezpečí":5}'::jsonb
    else coalesce(previous_round.metrics,
      '{"Utajení":5,"Spojení":5,"Morálka":5,"Bezpečí":5}'::jsonb)
    end
  ))
  from public.game_rooms room
  cross join lateral generate_series(1, room.round_number) as turn(round_number)
  left join public.cell_rounds previous_round
    on previous_round.cell_id = cell.id and previous_round.round_number = turn.round_number - 1
  where room.id = cell.room_id
), 0);

update public.player_private player set personal_score = (
  select count(*)::integer
  from public.player_public member
  join public.cell_rounds outcome on outcome.cell_id = member.cell_id
  join public.role_targets target on target.role_id = player.role_id
    and target.round_number = outcome.round_number
    and target.choice = outcome.winner
  where member.user_id = player.user_id and outcome.winner is not null
);

create or replace function public.configured_phase_seconds(
  p_durations jsonb,
  p_round_number integer,
  p_phase text,
  p_test_mode boolean
)
returns integer
language plpgsql
immutable
set search_path = public
as $$
declare phase_seconds integer;
begin
  if p_phase = 'intro' then
    phase_seconds := (p_durations->>'intro')::integer;
  elsif p_phase in ('reading', 'discussion', 'voting', 'result') then
    phase_seconds := ((p_durations -> (case when p_round_number = 1 then 'round1' else 'round' end)) ->> p_phase)::integer;
  else
    raise exception 'Pro fázi % není nastavena délka.', p_phase;
  end if;

  if phase_seconds is null or phase_seconds not between 30 and 3600 then
    raise exception 'Nastavená délka fáze % není platná.', p_phase;
  end if;
  if p_test_mode then return greatest(2, round(phase_seconds * 0.03)::integer); end if;
  return phase_seconds;
end;
$$;
revoke all on function public.configured_phase_seconds(jsonb, integer, text, boolean) from public, anon, authenticated;
grant execute on function public.configured_phase_seconds(jsonb, integer, text, boolean) to service_role;

drop function if exists public.create_room(text, text, boolean, jsonb);
create function public.create_room(
  p_code text,
  p_host_secret text,
  p_test_mode boolean,
  p_phase_durations jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare new_room public.game_rooms;
declare valid_duration_count integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Založení místnosti je dostupné pouze přes učitelský server.';
  end if;
  if p_code !~ '^[A-Z0-9]{6}$' or char_length(p_host_secret) < 32 then
    raise exception 'Neplatný kód místnosti nebo učitelský klíč.';
  end if;
  if p_phase_durations is null
    or jsonb_typeof(p_phase_durations) is distinct from 'object'
    or jsonb_typeof(p_phase_durations->'round1') is distinct from 'object'
    or jsonb_typeof(p_phase_durations->'round') is distinct from 'object' then
    raise exception 'Nastavení délek fází není platné.';
  end if;

  select count(*) into valid_duration_count
  from jsonb_array_elements(jsonb_build_array(
    p_phase_durations->'intro',
    p_phase_durations->'round1'->'reading',
    p_phase_durations->'round1'->'discussion',
    p_phase_durations->'round1'->'voting',
    p_phase_durations->'round1'->'result',
    p_phase_durations->'round'->'reading',
    p_phase_durations->'round'->'discussion',
    p_phase_durations->'round'->'voting',
    p_phase_durations->'round'->'result'
  )) as item(value)
  where jsonb_typeof(item.value) = 'number'
    and case
      when (item.value #>> '{}') ~ '^[0-9]+$'
        then (item.value #>> '{}')::integer between 30 and 3600
      else false
    end;
  if valid_duration_count <> 9 then
    raise exception 'Každá délka musí být celé číslo sekund v rozsahu 30 až 3600.';
  end if;

  insert into public.game_rooms (room_code, host_secret_hash, test_mode, phase_durations)
  values (upper(p_code), crypt(p_host_secret, gen_salt('bf')), p_test_mode, p_phase_durations)
  returning * into new_room;
  return jsonb_build_object('id', new_room.id, 'code', new_room.room_code);
end;
$$;
revoke all on function public.create_room(text, text, boolean, jsonb) from public, anon, authenticated;
grant execute on function public.create_room(text, text, boolean, jsonb) to service_role;

create or replace function public.advance_room(target_room uuid, teacher_override boolean default false)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare room_row public.game_rooms;
declare next_phase text;
declare cell_row record;
declare counts jsonb;
declare max_count integer;
declare winner text;
declare next_metrics jsonb;
declare disagreement integer;
declare vote_total integer;
declare transition_anchor timestamptz;
begin
  select * into room_row from public.game_rooms where id = target_room for update;
  if room_row.state <> 'playing' then return; end if;
  if not teacher_override and room_row.phase_ends_at > now() then return; end if;
  transition_anchor := case when teacher_override then now() else room_row.phase_ends_at end;

  if room_row.phase = 'discussion' and exists (
    select 1 from public.game_cells where room_id = target_room and agreed_choice is null
  ) then
    if teacher_override then raise exception 'Před hlasováním musí každá buňka zapsat domluvenou volbu.'; end if;
    update public.game_rooms set phase_ends_at = transition_anchor + interval '30 seconds' where id = target_room;
    return;
  end if;

  if room_row.phase = 'intro' then
    update public.game_cells
      set score_points = score_points + public.score_cell_metrics(metrics)
      where room_id = target_room;
    update public.game_rooms set round_number = 1, phase = 'reading',
      phase_ends_at = transition_anchor + make_interval(secs => public.configured_phase_seconds(
        room_row.phase_durations, 1, 'reading', room_row.test_mode
      ))
      where id = target_room;
    return;
  elsif room_row.phase = 'reading' then
    next_phase := 'discussion';
  elsif room_row.phase = 'discussion' then
    next_phase := 'voting';
  elsif room_row.phase = 'voting' then
    next_phase := 'result';
  elsif room_row.phase = 'result' then
    if room_row.round_number = 6 then
      update public.game_rooms set phase = 'done', state = 'done', phase_ends_at = null where id = target_room;
      return;
    end if;
    update public.game_cells
      set score_points = score_points + public.score_cell_metrics(metrics)
      where room_id = target_room;
    update public.game_rooms set round_number = round_number + 1, phase = 'reading',
      phase_ends_at = transition_anchor + make_interval(secs => public.configured_phase_seconds(
        room_row.phase_durations, room_row.round_number + 1, 'reading', room_row.test_mode
      ))
      where id = target_room;
    return;
  elsif room_row.phase in ('epilogue', 'closing') then
    update public.game_rooms set phase = 'done', state = 'done', phase_ends_at = null where id = target_room;
    return;
  else
    return;
  end if;

  if next_phase = 'result' then
    for cell_row in select * from public.game_cells where room_id = target_room loop
      select jsonb_build_object(
        'A', count(*) filter (where choice = 'A'),
        'B', count(*) filter (where choice = 'B'),
        'C', count(*) filter (where choice = 'C')
      ), count(*) into counts, vote_total
      from public.game_votes where cell_id = cell_row.id and round_number = room_row.round_number;
      select max(value::integer) into max_count from jsonb_each_text(counts);
      select key into winner from jsonb_each_text(counts) where value::integer = max_count and max_count > 0;
      if (select count(*) from jsonb_each_text(counts) where value::integer = max_count) <> 1 then
        winner := null;
      end if;
      next_metrics := cell_row.metrics;
      if winner is null then
        next_metrics := jsonb_set(next_metrics, '{Morálka}', to_jsonb(greatest(0, (next_metrics->>'Morálka')::integer - 1)));
        next_metrics := jsonb_set(next_metrics, '{Spojení}', to_jsonb(greatest(0, (next_metrics->>'Spojení')::integer - 1)));
      else
        next_metrics := public.apply_choice_effect(next_metrics, room_row.round_number, winner);
        update public.player_private pp set personal_score = least(6, pp.personal_score + 1)
        from public.player_public p, public.role_targets target
        where p.user_id = pp.user_id and p.cell_id = cell_row.id
          and target.role_id = pp.role_id
          and target.round_number = room_row.round_number
          and target.choice = winner;
      end if;
      select count(*) into disagreement from public.game_votes
        where cell_id = cell_row.id and round_number = room_row.round_number
          and choice <> cell_row.agreed_choice;
      update public.game_cells set metrics = next_metrics, current_result = jsonb_build_object(
        'counts', counts, 'winner', winner, 'agreed', cell_row.agreed_choice,
        'disagreement', disagreement, 'notice', case when winner is null then 'Buňka se neshodla'
          when disagreement > 0 then disagreement || ' hlasů šlo mimo domluvenou linii'
          else '' end
      ) where id = cell_row.id;
      insert into public.cell_rounds (cell_id, round_number, agreed_choice, counts, winner, metrics, notice)
      values (cell_row.id, room_row.round_number, cell_row.agreed_choice, counts, winner, next_metrics,
        case when winner is null then 'Buňka se neshodla'
          when disagreement > 0 then disagreement || ' hlasů šlo mimo domluvenou linii'
          else '' end)
      on conflict (cell_id, round_number) do update set counts = excluded.counts, winner = excluded.winner,
        metrics = excluded.metrics, notice = excluded.notice;
    end loop;
  end if;

  update public.game_rooms set phase = next_phase,
    phase_ends_at = transition_anchor + make_interval(secs => public.configured_phase_seconds(
      room_row.phase_durations, room_row.round_number, next_phase, room_row.test_mode
    ))
    where id = target_room;
  if next_phase = 'discussion' then
    update public.game_cells set agreed_choice = case when room_row.test_mode then 'A' else null end,
      current_result = null where room_id = target_room;
  elsif next_phase = 'voting' and room_row.test_mode then
    insert into public.game_votes (user_id, room_id, cell_id, round_number, choice, reflection)
    select p.user_id, target_room, p.cell_id, room_row.round_number,
      case
        when room_row.round_number = 1 and pp.role_id in (1,3) then 'A'
        when room_row.round_number = 1 and pp.role_id in (2,4) then 'B'
        when room_row.round_number = 1 then 'C'
        when pp.role_id % 3 = 1 then 'A'
        when pp.role_id % 3 = 2 then 'B'
        else 'C'
      end,
      case when room_row.round_number = 3 then 'Simulovaná odpověď do testu.' else '' end
    from public.player_public p
    join public.player_private pp on pp.user_id = p.user_id
    where p.room_id = target_room and p.is_simulated
      and (room_row.round_number = 1 or pp.role_id <> 4)
    on conflict (user_id, round_number) do nothing;
  end if;
end;
$$;

create or replace function public.get_private_content_state()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room_id uuid;
  v_cell_id uuid;
  v_role_id integer;
  v_personal_score integer;
  v_round_number integer;
  v_phase text;
  v_winning_choice text;
begin
  if auth.uid() is null then raise exception 'Chybí hráčská relace.'; end if;

  select p.room_id, p.cell_id into v_room_id, v_cell_id
  from public.player_public p where p.user_id = auth.uid();
  if v_room_id is null then raise exception 'Hráč není připojen k místnosti.'; end if;

  select p.role_id, p.personal_score into v_role_id, v_personal_score
  from public.player_private p where p.user_id = auth.uid();
  if not found then raise exception 'Soukromá karta hráče zatím není dostupná.'; end if;

  select r.round_number, r.phase into v_round_number, v_phase
  from public.game_rooms r where r.id = v_room_id;

  select cr.winner into v_winning_choice
  from public.cell_rounds cr
  where cr.cell_id = v_cell_id and cr.round_number = v_round_number;

  return pg_catalog.jsonb_build_object(
    'role_id', v_role_id,
    'personal_score', v_personal_score,
    'round_number', v_round_number,
    'phase', v_phase,
    'winning_choice', v_winning_choice
  );
end;
$$;
revoke all on function public.get_private_content_state() from public, anon, authenticated;
grant execute on function public.get_private_content_state() to authenticated;

notify pgrst, 'reload schema';
