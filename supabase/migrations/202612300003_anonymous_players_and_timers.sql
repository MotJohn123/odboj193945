alter table public.game_rooms
  add column if not exists phase_durations jsonb not null default
    '{"intro":180,"round1":{"reading":60,"discussion":120,"voting":60,"result":60},"round":{"reading":60,"discussion":150,"voting":60,"result":90},"epilogue":180,"closing":240}'::jsonb;

drop function if exists public.create_room(text, text, boolean);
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
    p_phase_durations->'round'->'result',
    p_phase_durations->'epilogue',
    p_phase_durations->'closing'
  )) as item(value)
  where jsonb_typeof(item.value) = 'number'
    and case
      when (item.value #>> '{}') ~ '^[0-9]+$'
        then (item.value #>> '{}')::integer between 30 and 3600
      else false
    end;
  if valid_duration_count <> 11 then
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
  elsif p_phase = 'epilogue' then
    phase_seconds := (p_durations->>'epilogue')::integer;
  elsif p_phase = 'closing' then
    phase_seconds := (p_durations->>'closing')::integer;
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

create or replace function public.set_configured_phase_deadline()
returns trigger
language plpgsql
set search_path = public
as $$
declare anchor timestamptz;
begin
  if new.phase = 'done' then
    new.phase_ends_at := null;
    return new;
  end if;
  if new.state <> 'playing' then return new; end if;
  if new.phase is not distinct from old.phase
    and not (old.state = 'setup' and new.state = 'playing') then
    return new;
  end if;

  anchor := case
    when old.state = 'playing' and old.phase_ends_at > clock_timestamp() then clock_timestamp()
    else coalesce(old.phase_ends_at, clock_timestamp())
  end;
  new.phase_ends_at := anchor + make_interval(secs => public.configured_phase_seconds(
    new.phase_durations, new.round_number, new.phase, new.test_mode
  ));
  return new;
end;
$$;

drop trigger if exists configured_phase_deadline on public.game_rooms;
create trigger configured_phase_deadline
  before update of phase, state on public.game_rooms
  for each row execute function public.set_configured_phase_deadline();

drop function if exists public.join_room(text, text);
alter table public.player_public drop column nickname;
create function public.join_room(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare target_room public.game_rooms;
begin
  if auth.uid() is null then raise exception 'Chybí anonymní relace.'; end if;
  select * into target_room from public.game_rooms where room_code = upper(trim(p_code)) for update;
  if target_room.id is null or target_room.state <> 'setup' then
    raise exception 'Místnost neexistuje nebo už hra začala.';
  end if;
  insert into public.player_public (user_id, room_id)
  values (auth.uid(), target_room.id)
  on conflict (user_id) do update set
    connected = true,
    last_seen = now()
  where player_public.room_id = target_room.id;
  if not found then raise exception 'Tato anonymní relace už patří jiné místnosti.'; end if;
  insert into public.player_private (user_id) values (auth.uid()) on conflict do nothing;
  return jsonb_build_object('room_id', target_room.id, 'code', target_room.room_code, 'state', target_room.state);
end;
$$;
revoke all on function public.join_room(text) from public, anon, authenticated;
grant execute on function public.join_room(text) to authenticated;

create or replace function public.host_seed_test_cell(p_code text, p_secret text, p_player_count integer)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare target_room uuid;
declare test_cell uuid;
declare test_user uuid;
declare role_number integer;
begin
  target_room := public.host_room_id(p_code, p_secret);
  if p_player_count not in (4,5) then raise exception 'Zkušební buňka musí mít 4 nebo 5 hráčů.'; end if;
  if not exists (select 1 from public.game_rooms where id = target_room and state = 'setup' and test_mode) then
    raise exception 'Simulované hráče lze přidat pouze do zkušební místnosti před spuštěním.';
  end if;
  if exists (select 1 from public.player_public where room_id = target_room) then
    raise exception 'Zkušební místnost už obsahuje hráče.';
  end if;
  insert into public.game_cells (room_id, label) values (target_room, 'Zkušební buňka')
    returning id into test_cell;
  for role_number in 1..p_player_count loop
    insert into public.player_public (user_id, room_id, cell_id, is_simulated, connected)
    values (gen_random_uuid(), target_room, test_cell, true, true)
    returning user_id into test_user;
    insert into public.player_private (user_id, role_id) values (test_user, role_number);
  end loop;
end;
$$;

create or replace function public.get_game_state()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare player_row public.player_public;
declare room_row public.game_rooms;
declare own_role integer;
declare transition_count integer := 0;
begin
  select * into player_row from public.player_public where user_id = auth.uid();
  if player_row.user_id is null then raise exception 'Nejsi připojen/a k místnosti.'; end if;
  update public.player_public set connected = true, last_seen = now() where user_id = auth.uid();
  select * into room_row from public.game_rooms where id = player_row.room_id;
  while room_row.state = 'playing' and room_row.phase_ends_at <= now() and transition_count < 64 loop
    perform public.advance_room(room_row.id);
    select * into room_row from public.game_rooms where id = player_row.room_id;
    transition_count := transition_count + 1;
  end loop;
  select role_id into own_role from public.player_private where user_id = auth.uid();
  return jsonb_build_object(
    'room', jsonb_build_object('code', room_row.room_code, 'state', room_row.state,
      'phase', room_row.phase, 'round', room_row.round_number, 'phaseEndsAt', room_row.phase_ends_at,
      'testMode', room_row.test_mode, 'oralQuestion', room_row.oral_questions->>player_row.cell_id::text,
      'phaseDurations', room_row.phase_durations,
      'serverNow', clock_timestamp()),
    'me', jsonb_build_object('id', player_row.user_id, 'cellId', player_row.cell_id, 'roleId', own_role),
    'cell', (select to_jsonb(c) from public.game_cells c where c.id = player_row.cell_id),
    'members', (select coalesce(jsonb_agg(jsonb_build_object(
      'seat', member.seat, 'connected', member.connected
    ) order by member.seat), '[]'::jsonb) from (
      select row_number() over (order by p.user_id)::integer as seat,
        p.connected and p.last_seen > now() - interval '30 seconds' as connected
      from public.player_public p where p.cell_id = player_row.cell_id
    ) member),
    'rounds', (select coalesce(jsonb_agg(to_jsonb(cr) order by cr.round_number), '[]'::jsonb)
      from public.cell_rounds cr where cr.cell_id = player_row.cell_id),
    'myVote', (select to_jsonb(v) from public.game_votes v
      where v.user_id = auth.uid() and v.round_number = room_row.round_number),
    'hasVoted', exists(select 1 from public.game_votes v
      where v.user_id = auth.uid() and v.round_number = room_row.round_number)
  );
end;
$$;

create or replace function public.host_get_state(p_code text, p_secret text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare target_room uuid;
declare room_state text;
declare phase_deadline timestamptz;
declare transition_count integer := 0;
begin
  target_room := public.host_room_id(p_code, p_secret);
  loop
    select state, phase_ends_at into room_state, phase_deadline
      from public.game_rooms where id = target_room;
    exit when room_state <> 'playing' or phase_deadline > now() or transition_count >= 64;
    perform public.advance_room(target_room);
    transition_count := transition_count + 1;
  end loop;
  return (
    select jsonb_build_object(
      'room', jsonb_build_object('code', room_code, 'state', state, 'phase', phase,
        'round', round_number, 'phaseEndsAt', phase_ends_at, 'testMode', test_mode,
        'serverNow', clock_timestamp(),
        'canDelete', created_at <= now() - interval '1 hour'),
      'players', (select coalesce(jsonb_agg(jsonb_build_object('id', p.user_id,
        'cellId', p.cell_id, 'role', pp.role_id,
        'connected', p.connected and (p.is_simulated or p.last_seen > now() - interval '30 seconds'),
        'hasVoted', exists(select 1 from public.game_votes v
          where v.user_id = p.user_id and v.round_number = r.round_number)
      ) order by p.user_id), '[]'::jsonb)
        from public.player_public p left join public.player_private pp on pp.user_id = p.user_id
        where p.room_id = r.id),
      'cells', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', c.id, 'label', c.label, 'metrics', c.metrics, 'agreed', c.agreed_choice,
        'question', r.oral_questions->>c.id::text,
        'result', c.current_result, 'rounds', (select coalesce(jsonb_agg(to_jsonb(cr) order by cr.round_number), '[]'::jsonb)
          from public.cell_rounds cr where cr.cell_id = c.id))), '[]'::jsonb)
        from public.game_cells c where c.room_id = r.id),
      'reflections', (select coalesce(jsonb_agg(jsonb_build_object('cell', c.label,
        'text', v.reflection)), '[]'::jsonb)
        from public.game_votes v join public.game_cells c on c.id = v.cell_id
        where v.room_id = r.id and v.round_number = 3 and v.reflection <> '')
    )
    from public.game_rooms r where r.id = target_room
  );
end;
$$;

notify pgrst, 'reload schema';
