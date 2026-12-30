create or replace function public.create_room(p_code text, p_host_secret text, p_test_mode boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare new_room public.game_rooms;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Založení místnosti je dostupné pouze přes učitelský server.';
  end if;
  if p_code !~ '^[A-Z0-9]{6}$' or char_length(p_host_secret) < 32 then
    raise exception 'Neplatný kód místnosti nebo učitelský klíč.';
  end if;
  insert into public.game_rooms (room_code, host_secret_hash, test_mode)
  values (upper(p_code), crypt(p_host_secret, gen_salt('bf')), p_test_mode)
  returning * into new_room;
  return jsonb_build_object('id', new_room.id, 'code', new_room.room_code);
end;
$$;

revoke all on function public.create_room(text,text,boolean) from public, anon, authenticated;
grant execute on function public.create_room(text,text,boolean) to service_role;
