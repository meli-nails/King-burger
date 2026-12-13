create or replace function public.create_delivery_run_secure(
  p_driver_id uuid,
  p_order_ids uuid[],
  p_admin_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_run_id uuid;
  v_order_id uuid;
  v_count integer;
  v_position integer := 0;
  v_driver_name text;
begin
  if p_admin_id is null or not exists (
    select 1 from public.admins a
    where a.user_id = p_admin_id and a.is_active = true
  ) then
    raise exception using errcode = '42501', message = 'admin_not_authorized';
  end if;

  if p_driver_id is null or p_order_ids is null
     or cardinality(p_order_ids) < 2 or cardinality(p_order_ids) > 15
     or array_position(p_order_ids, null) is not null
     or (select count(distinct value) from unnest(p_order_ids) as ids(value)) <> cardinality(p_order_ids) then
    raise exception using errcode = '22023', message = 'invalid_delivery_run';
  end if;

  select d.display_name into v_driver_name
  from public.delivery_drivers d
  where d.user_id = p_driver_id and d.is_active = true;
  if not found then
    raise exception using errcode = '22023', message = 'driver_not_available';
  end if;

  if exists (
    select 1 from public.delivery_runs r
    where r.driver_id = p_driver_id and r.status in ('assigned','in_progress')
  ) then
    raise exception using errcode = '23505', message = 'driver_has_active_run';
  end if;

  perform o.id
  from public.orders o
  where o.id = any(p_order_ids)
  order by o.created_at, o.id
  for update;

  select count(*) into v_count
  from public.orders o
  where o.id = any(p_order_ids)
    and o.order_status = 'ready'
    and o.assigned_driver_id is null
    and o.archived_at is null;

  if v_count <> cardinality(p_order_ids) then
    raise exception using errcode = '22023', message = 'orders_not_available_for_run';
  end if;

  insert into public.delivery_runs(driver_id, status, created_by, updated_at)
  values (p_driver_id, 'assigned', p_admin_id, now())
  returning id into v_run_id;

  foreach v_order_id in array p_order_ids loop
    v_position := v_position + 1;

    update public.orders
    set assigned_driver_id = p_driver_id,
        updated_at = now()
    where id = v_order_id
      and order_status = 'ready'
      and assigned_driver_id is null;

    if not found then
      raise exception using errcode = '40001', message = 'orders_changed_during_assignment';
    end if;

    insert into public.delivery_run_orders(run_id, order_id, stop_order, status)
    values (v_run_id, v_order_id, v_position, 'pending');

    insert into public.order_status_history(order_id, previous_status, new_status, changed_by, note)
    values (v_order_id, 'ready', 'ready', p_admin_id,
      'Asignado al recorrido múltiple ' || v_run_id::text || ' (' || v_position::text || '/' || cardinality(p_order_ids)::text || ')');
  end loop;

  return jsonb_build_object(
    'id', v_run_id,
    'driver_id', p_driver_id,
    'driver_name', v_driver_name,
    'orders_count', v_position,
    'status', 'assigned'
  );
end;
$$;

revoke all on function public.create_delivery_run_secure(uuid, uuid[], uuid) from public;
revoke all on function public.create_delivery_run_secure(uuid, uuid[], uuid) from anon;
revoke all on function public.create_delivery_run_secure(uuid, uuid[], uuid) from authenticated;
grant execute on function public.create_delivery_run_secure(uuid, uuid[], uuid) to service_role;
