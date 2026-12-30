create extension if not exists pgcrypto with schema extensions;

create table if not exists public.game_rooms (
  id uuid primary key default gen_random_uuid(),
  room_code text not null unique check (room_code ~ '^[A-Z0-9]{6}$'),
  host_secret_hash text not null,
  test_mode boolean not null default false,
  state text not null default 'setup',
  round_number integer not null default 0 check (round_number between 0 and 6),
  phase text not null default 'setup',
  phase_ends_at timestamptz,
  paused_seconds integer,
  created_at timestamptz not null default now(),
  oral_questions jsonb not null default '{}'::jsonb
);

create table if not exists public.game_cells (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.game_rooms(id) on delete cascade,
  label text not null,
  metrics jsonb not null default '{"Utajení":5,"Spojení":5,"Morálka":5,"Bezpečí":5}'::jsonb,
  agreed_choice text check (agreed_choice in ('A','B','C')),
  current_result jsonb,
  unique (room_id, label)
);

create table if not exists public.player_public (
  user_id uuid primary key,
  room_id uuid not null references public.game_rooms(id) on delete cascade,
  cell_id uuid references public.game_cells(id) on delete set null,
  nickname text not null check (char_length(nickname) between 1 and 24),
  is_simulated boolean not null default false,
  connected boolean not null default true,
  last_seen timestamptz not null default now()
);

create table if not exists public.player_private (
  user_id uuid primary key references public.player_public(user_id) on delete cascade,
  role_id integer check (role_id between 1 and 5),
  personal_score integer not null default 0 check (personal_score between 0 and 6)
);

create table if not exists public.game_votes (
  user_id uuid not null references public.player_public(user_id) on delete cascade,
  room_id uuid not null references public.game_rooms(id) on delete cascade,
  cell_id uuid not null references public.game_cells(id) on delete cascade,
  round_number integer not null check (round_number between 1 and 6),
  choice text not null check (choice in ('A','B','C')),
  reason_label text not null check (reason_label in (
    'Dohodnuté rozhodnutí s ostatními členy',
    'Vlastní rozhodnutí proti dohodnutému cíli.'
  )),
  reflection text not null default '',
  submitted_at timestamptz not null default now(),
  primary key (user_id, round_number),
  check (char_length(reflection) <= 80)
);

create table if not exists public.cell_rounds (
  cell_id uuid not null references public.game_cells(id) on delete cascade,
  round_number integer not null check (round_number between 1 and 6),
  agreed_choice text check (agreed_choice in ('A','B','C')),
  counts jsonb not null,
  winner text check (winner in ('A','B','C')),
  metrics jsonb not null,
  notice text not null default '',
  primary key (cell_id, round_number)
);

create table if not exists public.role_targets (
  role_id integer not null check (role_id between 1 and 5),
  round_number integer not null check (round_number between 1 and 6),
  choice text not null check (choice in ('A','B','C')),
  primary key (role_id, round_number)
);

insert into public.role_targets (role_id, round_number, choice) values
  (1,1,'A'),(1,2,'A'),(1,3,'A'),(1,4,'A'),(1,5,'A'),(1,6,'A'),
  (2,1,'B'),(2,2,'C'),(2,3,'B'),(2,4,'C'),(2,5,'B'),(2,6,'C'),
  (3,1,'B'),(3,2,'C'),(3,3,'B'),(3,4,'C'),(3,5,'C'),(3,6,'A'),
  (4,1,'C'),(4,2,'B'),(4,3,'A'),(4,4,'B'),(4,5,'A'),(4,6,'B'),
  (5,1,'B'),(5,2,'C'),(5,3,'C'),(5,4,'C'),(5,5,'B'),(5,6,'C')
on conflict (role_id, round_number) do update set choice = excluded.choice;

create or replace function public.is_room_member(target_room uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.player_public p
    where p.room_id = target_room and p.user_id = auth.uid()
  );
$$;

alter table public.game_cells enable row level security;
alter table public.player_public enable row level security;
alter table public.player_private enable row level security;
alter table public.game_votes enable row level security;
alter table public.cell_rounds enable row level security;
alter table public.game_rooms enable row level security;
alter table public.role_targets enable row level security;

drop policy if exists "Room members can read their cells" on public.game_cells;
create policy "Room members can read their cells" on public.game_cells
  for select using (public.is_room_member(room_id));

drop policy if exists "Room members can read public player profiles" on public.player_public;
create policy "Room members can read public player profiles" on public.player_public
  for select using (public.is_room_member(room_id));

drop policy if exists "Players can read their own private profile" on public.player_private;
create policy "Players can read their own private profile" on public.player_private
  for select using (user_id = auth.uid());

drop policy if exists "Cell members can read round summaries" on public.cell_rounds;
create policy "Cell members can read round summaries" on public.cell_rounds
  for select using (
    exists (
      select 1 from public.player_public p
      where p.user_id = auth.uid() and p.cell_id = cell_rounds.cell_id
    )
  );

drop policy if exists "No direct vote reads" on public.game_votes;
create policy "No direct vote reads" on public.game_votes
  for select using (false);
drop policy if exists "No direct room reads" on public.game_rooms;
create policy "No direct room reads" on public.game_rooms
  for select using (false);
drop policy if exists "No direct target reads" on public.role_targets;
create policy "No direct target reads" on public.role_targets
  for select using (false);

revoke all on public.game_rooms, public.game_cells, public.player_public, public.player_private,
  public.game_votes, public.cell_rounds, public.role_targets from anon, authenticated;
grant select on public.game_cells, public.player_public, public.player_private, public.cell_rounds to authenticated;

create or replace function public.host_room_id(p_code text, p_secret text)
returns uuid
language plpgsql
security definer
set search_path = public, extensions
as $$
declare found_id uuid;
begin
  select id into found_id from public.game_rooms
  where room_code = upper(p_code) and host_secret_hash = crypt(p_secret, host_secret_hash);
  if found_id is null then raise exception 'Neplatný kód nebo učitelský klíč.'; end if;
  return found_id;
end;
$$;

create or replace function public.create_room(p_code text, p_host_secret text, p_test_mode boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare new_room public.game_rooms;
begin
  if auth.uid() is null then raise exception 'Chybí anonymní relace.'; end if;
  if p_code !~ '^[A-Z0-9]{6}$' or char_length(p_host_secret) < 32 then
    raise exception 'Neplatný kód místnosti nebo učitelský klíč.';
  end if;
  insert into public.game_rooms (room_code, host_secret_hash, test_mode)
  values (upper(p_code), crypt(p_host_secret, gen_salt('bf')), p_test_mode)
  returning * into new_room;
  return jsonb_build_object('id', new_room.id, 'code', new_room.room_code);
end;
$$;

create or replace function public.join_room(p_code text, p_nickname text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare target_room public.game_rooms;
begin
  if auth.uid() is null then raise exception 'Chybí anonymní relace.'; end if;
  if char_length(trim(p_nickname)) not between 1 and 24 then
    raise exception 'Přezdívka musí mít 1 až 24 znaků.';
  end if;
  select * into target_room from public.game_rooms where room_code = upper(trim(p_code)) for update;
  if target_room.id is null or target_room.state <> 'setup' then
    raise exception 'Místnost neexistuje nebo už hra začala.';
  end if;
  insert into public.player_public (user_id, room_id, nickname)
  values (auth.uid(), target_room.id, trim(p_nickname))
  on conflict (user_id) do update set
    nickname = excluded.nickname,
    connected = true,
    last_seen = now()
  where player_public.room_id = target_room.id;
  if not found then raise exception 'Tato anonymní relace už patří jiné místnosti.'; end if;
  insert into public.player_private (user_id) values (auth.uid()) on conflict do nothing;
  return jsonb_build_object('room_id', target_room.id, 'code', target_room.room_code, 'state', target_room.state);
end;
$$;

create or replace function public.leave_room()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.player_public where user_id = auth.uid();
end;
$$;

create or replace function public.host_assign_players(p_code text, p_secret text, p_assignments jsonb)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare target_room uuid;
declare group_row record;
begin
  target_room := public.host_room_id(p_code, p_secret);
  if not exists (select 1 from public.game_rooms where id = target_room and state = 'setup') then
    raise exception 'Rozdělení lze měnit pouze před spuštěním.';
  end if;
  if jsonb_typeof(p_assignments) <> 'array' or jsonb_array_length(p_assignments) = 0 then
    raise exception 'Rozdělení hráčů není platné.';
  end if;
  delete from public.game_cells where room_id = target_room;
  update public.player_public set cell_id = null where room_id = target_room;
  update public.player_private set role_id = null
    where user_id in (select user_id from public.player_public where room_id = target_room);
  for group_row in
    select value->>'cell' as cell_name,
           count(*) as member_count,
           count(distinct (value->>'role')::integer) as role_count,
           array_agg(value->>'user_id') as user_ids,
           array_agg((value->>'role')::integer) as roles
    from jsonb_array_elements(p_assignments)
    group by value->>'cell'
  loop
    if group_row.member_count not between 4 and 5 or group_row.role_count <> group_row.member_count then
      raise exception 'Každá buňka musí mít 4–5 hráčů a jedinečné role.';
    end if;
    if exists (select 1 from unnest(group_row.roles) as role_value(role_id) where role_id < 1 or role_id > 5)
       or (group_row.member_count = 4 and 5 = any(group_row.roles)) then
      raise exception 'Role buňky nejsou platně rozdělené.';
    end if;
    insert into public.game_cells (room_id, label) values (target_room, group_row.cell_name);
    update public.player_public p set cell_id = c.id
      from public.game_cells c
      where c.room_id = target_room and c.label = group_row.cell_name
        and p.user_id::text = any(group_row.user_ids);
    update public.player_private pp set role_id = (a.value->>'role')::integer
      from jsonb_array_elements(p_assignments) a
      where pp.user_id = (a.value->>'user_id')::uuid
        and a.value->>'cell' = group_row.cell_name;
  end loop;
  if (select count(*) from public.player_public where room_id = target_room)
     <> jsonb_array_length(p_assignments) then
    raise exception 'Rozdělení musí obsahovat každého připojeného hráče právě jednou.';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_assignments) a
    where not exists (
      select 1 from public.player_public p
      where p.user_id = (a.value->>'user_id')::uuid and p.room_id = target_room
    )
  ) then raise exception 'Rozdělení obsahuje hráče z jiné místnosti.'; end if;
end;
$$;

create or replace function public.host_start(p_code text, p_secret text)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare target_room public.game_rooms;
begin
  select * into target_room from public.game_rooms
    where id = public.host_room_id(p_code, p_secret) for update;
  if target_room.state <> 'setup' then raise exception 'Místnost už byla spuštěna.'; end if;
  if exists (
    select 1 from public.game_cells c
    left join public.player_public p on p.cell_id = c.id
    where c.room_id = target_room.id
    group by c.id having count(p.user_id) not between 4 and 5
  ) or not exists (select 1 from public.game_cells where room_id = target_room.id) then
    raise exception 'Před spuštěním rozděl všechny hráče do buněk po 4–5.';
  end if;
  if exists (select 1 from public.player_public where room_id = target_room.id and cell_id is null) then
    raise exception 'Každý připojený hráč musí být zařazen do buňky.';
  end if;
  update public.game_rooms set state = 'playing', phase = 'intro', phase_ends_at =
    now() + case when test_mode then interval '6 seconds' else interval '3 minutes' end
    where id = target_room.id;
end;
$$;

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
    insert into public.player_public (user_id, room_id, cell_id, nickname, is_simulated, connected)
    values (gen_random_uuid(), target_room, test_cell, 'Simulovaný hráč ' || role_number, true, true)
    returning user_id into test_user;
    insert into public.player_private (user_id, role_id) values (test_user, role_number);
  end loop;
end;
$$;

create or replace function public.set_agreed_choice(p_choice text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare room_row public.game_rooms;
declare own_cell uuid;
begin
  select cell_id into own_cell from public.player_public where user_id = auth.uid();
  select r.* into room_row from public.game_rooms r
    join public.player_public p on p.room_id = r.id where p.user_id = auth.uid();
  if room_row.phase <> 'discussion' or p_choice not in ('A','B','C') then
    raise exception 'Domluvenou volbu lze měnit jen během diskuze.';
  end if;
  update public.game_cells set agreed_choice = p_choice where id = own_cell;
end;
$$;

create or replace function public.submit_vote(p_choice text, p_reason text, p_reflection text default '')
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare room_row public.game_rooms;
declare own_player public.player_public;
declare own_role integer;
declare target text;
declare new_score integer;
begin
  select * into own_player from public.player_public where user_id = auth.uid();
  select * into room_row from public.game_rooms where id = own_player.room_id;
  if room_row.phase <> 'voting' or room_row.phase_ends_at <= now() then raise exception 'Hlasování už skončilo.'; end if;
  if not exists (select 1 from public.game_cells where id = own_player.cell_id and agreed_choice is not null) then
    raise exception 'Buňka nejdřív musí zapsat domluvenou volbu.';
  end if;
  if p_choice not in ('A','B','C') or p_reason not in (
    'Dohodnuté rozhodnutí s ostatními členy',
    'Vlastní rozhodnutí proti dohodnutému cíli'
  ) then raise exception 'Vyber platnou volbu a povinný štítek důvodu.'; end if;
  if room_row.round_number = 3 and (char_length(trim(p_reflection)) < 1 or char_length(trim(p_reflection)) > 80) then
    raise exception 'Ve 3. kole napiš jednu větu o délce 1–80 znaků.';
  end if;
  if room_row.round_number <> 3 and p_reflection <> '' then raise exception 'Text je povolen pouze ve 3. kole.'; end if;
  select role_id into own_role from public.player_private where user_id = auth.uid();
  if own_role is null then raise exception 'Učitel ještě nepřiřadil tvoji roli.'; end if;
  insert into public.game_votes (user_id, room_id, cell_id, round_number, choice, reason_label, reflection)
  values (auth.uid(), own_player.room_id, own_player.cell_id, room_row.round_number, p_choice, p_reason, trim(p_reflection))
  on conflict (user_id, round_number) do update set
    choice = excluded.choice,
    reason_label = excluded.reason_label,
    reflection = excluded.reflection,
    submitted_at = now();
  select choice into target from public.role_targets where role_id = own_role and round_number = room_row.round_number;
  select count(*) into new_score
    from public.game_votes v
    join public.role_targets t on t.role_id = own_role and t.round_number = v.round_number and t.choice = v.choice
    where v.user_id = auth.uid();
  update public.player_private set personal_score = new_score where user_id = auth.uid();
  return jsonb_build_object('saved', true, 'earned_point', p_choice = target, 'score', new_score);
end;
$$;

create or replace function public.advance_room(target_room uuid, teacher_override boolean default false)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare room_row public.game_rooms;
declare next_phase text;
declare phase_seconds integer;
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
    update public.game_rooms set round_number = 1, phase = 'reading',
      phase_ends_at = transition_anchor + case when test_mode then interval '2 seconds' else interval '1 minute' end
      where id = target_room;
    return;
  end if;
  if room_row.phase = 'reading' then next_phase := 'discussion';
  elsif room_row.phase = 'discussion' then next_phase := 'voting';
  elsif room_row.phase = 'voting' then next_phase := 'result';
  elsif room_row.phase = 'result' then
    if room_row.round_number = 6 then
      update public.game_rooms set phase = 'epilogue', phase_ends_at =
        transition_anchor + case when test_mode then interval '2 seconds' else interval '3 minutes' end
        where id = target_room;
      return;
    end if;
    update public.game_rooms set round_number = round_number + 1, phase = 'reading',
      phase_ends_at = transition_anchor + case when test_mode then interval '2 seconds' else interval '1 minute' end
      where id = target_room;
    return;
  elsif room_row.phase = 'epilogue' then
    update public.game_rooms set phase = 'closing', phase_ends_at =
      transition_anchor + case when test_mode then interval '2 seconds' else interval '4 minutes' end
      where id = target_room;
    return;
  elsif room_row.phase = 'closing' then
    update public.game_rooms set phase = 'done', state = 'done', phase_ends_at = null where id = target_room;
    return;
  else return;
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
      if (select count(*) from jsonb_each_text(counts) where value::integer = max_count) <> 1 then winner := null; end if;
      next_metrics := cell_row.metrics;
      if winner is null then
        next_metrics := jsonb_set(next_metrics, '{Morálka}', to_jsonb(greatest(0, (next_metrics->>'Morálka')::integer - 1)));
        next_metrics := jsonb_set(next_metrics, '{Spojení}', to_jsonb(greatest(0, (next_metrics->>'Spojení')::integer - 1)));
      else
        next_metrics := public.apply_choice_effect(next_metrics, room_row.round_number, winner);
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
  phase_seconds := case
    when next_phase = 'discussion' and room_row.round_number = 1 then 120
    when next_phase = 'discussion' then 150
    when next_phase = 'voting' then 60
    when next_phase = 'result' and room_row.round_number = 1 then 60
    when next_phase = 'result' then 90
    else 60
  end;
  if room_row.test_mode then phase_seconds := greatest(2, round(phase_seconds * 0.03)::integer); end if;
  update public.game_rooms set phase = next_phase,
    phase_ends_at = transition_anchor + make_interval(secs => phase_seconds)
    where id = target_room;
  if next_phase = 'discussion' then
    update public.game_cells set agreed_choice = case when room_row.test_mode then 'A' else null end,
      current_result = null where room_id = target_room;
  elsif next_phase = 'voting' and room_row.test_mode then
    insert into public.game_votes (user_id, room_id, cell_id, round_number, choice, reason_label, reflection)
    select p.user_id, target_room, p.cell_id, room_row.round_number,
      case
        when room_row.round_number = 1 and pp.role_id in (1,3) then 'A'
        when room_row.round_number = 1 and pp.role_id in (2,4) then 'B'
        when room_row.round_number = 1 then 'C'
        when pp.role_id % 3 = 1 then 'A'
        when pp.role_id % 3 = 2 then 'B'
        else 'C'
      end,
      case when pp.role_id % 2 = 0 then 'Vlastní rozhodnutí proti dohodnutému cíli.'
        else 'Dohodnuté rozhodnutí s ostatními členy' end,
      case when room_row.round_number = 3 then 'Simulovaná odpověď do testu.' else '' end
    from public.player_public p
    join public.player_private pp on pp.user_id = p.user_id
    where p.room_id = target_room and p.is_simulated
      and (room_row.round_number = 1 or pp.role_id <> 4)
    on conflict (user_id, round_number) do nothing;
    update public.player_private pp set personal_score = (
      select count(*) from public.game_votes v
      join public.role_targets t on t.role_id = pp.role_id
        and t.round_number = v.round_number and t.choice = v.choice
      where v.user_id = pp.user_id
    )
    where pp.user_id in (select user_id from public.player_public
      where room_id = target_room and is_simulated);
  end if;
end;
$$;

create or replace function public.apply_choice_effect(metrics jsonb, round_number integer, choice text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare effects jsonb;
declare item record;
declare key_name text;
declare amount integer;
declare updated jsonb := metrics;
begin
  effects := case round_number
    when 1 then jsonb_build_object(
      'A','Spojení +2, Morálka +1, Utajení −2',
      'B','Utajení +1, Morálka +1, Spojení −1',
      'C','Utajení +2, Bezpečí +1, Morálka −2, Spojení −1')
    when 2 then jsonb_build_object(
      'A','Spojení +2, Morálka +1, Utajení −2, Bezpečí −1',
      'B','Spojení +1, Utajení −2, Morálka −1',
      'C','Utajení +2, Bezpečí +1, Spojení −2, Morálka −1')
    when 3 then jsonb_build_object(
      'A','Morálka +2, Spojení +1, Utajení −2, Bezpečí −3',
      'B','Utajení +1, Bezpečí +1, Spojení −1',
      'C','Bezpečí +2, Utajení +1, Morálka −3')
    when 4 then jsonb_build_object(
      'A','Spojení +1, Utajení +1, Morálka −1',
      'B','Spojení +1, Morálka −1',
      'C','Utajení −2, Morálka −1, Spojení +2')
    when 5 then jsonb_build_object(
      'A','Morálka +2, Spojení +1, Utajení −2, Bezpečí −2',
      'B','Bezpečí +1, Utajení +1, Spojení −1',
      'C','Utajení +2, Bezpečí +1, Morálka −2')
    when 6 then jsonb_build_object(
      'A','Spojení +1, Morálka +1, Bezpečí −1',
      'B','Spojení +1, Bezpečí −2, Morálka −1',
      'C','Utajení +2, Bezpečí +2, Spojení −2')
  end;
  for item in select regexp_matches(value, '(Utajení|Spojení|Morálka|Bezpečí) ([+−-])([0-9]+)', 'g') as parts
    from regexp_split_to_table(effects->>choice, ',\s*') as fragments(value)
  loop
    key_name := item.parts[1];
    amount := item.parts[3]::integer * case when item.parts[2] = '+' then 1 else -1 end;
    updated := jsonb_set(updated, array[key_name],
      to_jsonb(least(10, greatest(0, (updated->>key_name)::integer + amount))));
  end loop;
  return updated;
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
      'serverNow', clock_timestamp()),
    'me', jsonb_build_object('id', player_row.user_id, 'nickname', player_row.nickname,
      'cellId', player_row.cell_id, 'roleId', own_role),
    'cell', (select to_jsonb(c) from public.game_cells c where c.id = player_row.cell_id),
    'members', (select coalesce(jsonb_agg(jsonb_build_object('nickname', p.nickname,
      'connected', p.connected and p.last_seen > now() - interval '30 seconds')), '[]'::jsonb)
      from public.player_public p where p.cell_id = player_row.cell_id),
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
        'nickname', p.nickname, 'cellId', p.cell_id, 'role', pp.role_id,
        'connected', p.connected and (p.is_simulated or p.last_seen > now() - interval '30 seconds'),
        'hasVoted', exists(select 1 from public.game_votes v
          where v.user_id = p.user_id and v.round_number = r.round_number))), '[]'::jsonb)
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

create or replace function public.host_action(p_code text, p_secret text, p_action text, p_seconds integer default 0, p_question text default '', p_cell_label text default '')
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare target_room uuid;
begin
  target_room := public.host_room_id(p_code, p_secret);
  if p_action = 'pause' then
    update public.game_rooms set state = 'paused', paused_seconds = greatest(0, ceil(extract(epoch from (phase_ends_at - now())))::integer)
      where id = target_room and state = 'playing';
  elsif p_action = 'resume' then
    update public.game_rooms set state = 'playing', phase_ends_at = now() + make_interval(secs => coalesce(paused_seconds,0)), paused_seconds = null
      where id = target_room and state = 'paused';
  elsif p_action = 'extend' then
    if p_seconds <= 0 or p_seconds > 3600 then raise exception 'Prodloužení musí být 1–3600 sekund.'; end if;
    update public.game_rooms set phase_ends_at = phase_ends_at + make_interval(secs => p_seconds)
      where id = target_room and state = 'playing';
  elsif p_action = 'advance' then
    perform public.advance_room(target_room, true);
  elsif p_action = 'question' then
    update public.game_rooms set oral_questions = oral_questions || jsonb_build_object(
      cell.id::text, left(trim(p_question), 500)
    ) from public.game_cells cell
      where game_rooms.id = target_room and cell.room_id = target_room
        and cell.label = p_cell_label and char_length(trim(p_question)) <= 500;
    if not found then raise exception 'Buňka neexistuje nebo je otázka příliš dlouhá.'; end if;
  elsif p_action = 'delete' then
    if now() < (select created_at + interval '1 hour' from public.game_rooms where id = target_room) then
      raise exception 'Data lze smazat tlačítkem až jednu hodinu po založení místnosti.';
    end if;
    delete from public.game_rooms where id = target_room;
  else raise exception 'Neznámá učitelská akce.'; end if;
end;
$$;

revoke all on function public.create_room(text,text,boolean) from public;
revoke all on function public.host_room_id(text,text) from public;
revoke all on function public.join_room(text,text) from public;
revoke all on function public.leave_room() from public;
revoke all on function public.host_assign_players(text,text,jsonb) from public;
revoke all on function public.host_start(text,text) from public;
revoke all on function public.host_seed_test_cell(text,text,integer) from public;
revoke all on function public.host_action(text,text,text,integer,text,text) from public;
revoke all on function public.set_agreed_choice(text) from public;
revoke all on function public.submit_vote(text,text,text) from public;
revoke all on function public.get_game_state() from public;
revoke all on function public.host_get_state(text,text) from public;
revoke all on function public.advance_room(uuid,boolean) from public;
revoke all on function public.apply_choice_effect(jsonb,integer,text) from public;
grant execute on function public.create_room(text,text,boolean) to authenticated;
grant execute on function public.join_room(text,text) to authenticated;
grant execute on function public.leave_room() to authenticated;
grant execute on function public.host_assign_players(text,text,jsonb) to authenticated;
grant execute on function public.host_start(text,text) to authenticated;
grant execute on function public.host_seed_test_cell(text,text,integer) to authenticated;
grant execute on function public.host_action(text,text,text,integer,text,text) to authenticated;
grant execute on function public.set_agreed_choice(text) to authenticated;
grant execute on function public.submit_vote(text,text,text) to authenticated;
grant execute on function public.get_game_state() to authenticated;
grant execute on function public.host_get_state(text,text) to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table public.game_cells;
    exception when duplicate_object then null;
    end;
    begin
      alter publication supabase_realtime add table public.player_public;
    exception when duplicate_object then null;
    end;
    begin
      alter publication supabase_realtime add table public.cell_rounds;
    exception when duplicate_object then null;
    end;
  end if;
end;
$$;
