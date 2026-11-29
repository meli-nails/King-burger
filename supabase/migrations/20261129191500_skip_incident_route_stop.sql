create or replace function public.register_delivery_failure(p_order_id uuid,p_driver_id uuid,p_reason text,p_notes text default null) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v public.orders%rowtype;n integer;i uuid;nt text;
begin
 if p_reason not in('customer_unavailable','wrong_address','customer_refused','vehicle_issue','other') then raise exception 'invalid_delivery_failure_reason';end if;
 select * into v from public.orders where id=p_order_id for update;
 if not found then raise exception 'order_not_found';end if;
 if v.assigned_driver_id is distinct from p_driver_id then raise exception 'driver_not_assigned';end if;
 if v.order_status<>'on_the_way' then raise exception 'order_not_in_delivery';end if;
 if v.delivery_incident_status='open' then raise exception 'delivery_incident_open';end if;
 if v.delivery_arrived_at is null then raise exception 'arrival_not_registered';end if;
 if now()<v.delivery_arrived_at+interval '5 minutes' then raise exception 'delivery_wait_not_elapsed';end if;
 if v.delivery_attempt_count>=2 then raise exception 'delivery_attempt_limit_reached';end if;
 n:=v.delivery_attempt_count+1;nt:=nullif(left(trim(coalesce(p_notes,'')),500),'');
 insert into public.delivery_attempts(order_id,driver_id,attempt_cycle,attempt_number,reason,notes,arrived_at,failed_at) values(p_order_id,p_driver_id,v.delivery_attempt_cycle,n,p_reason,nt,v.delivery_arrived_at,now());
 update public.orders set delivery_attempt_count=n,delivery_arrived_at=null,delivery_incident_status=case when n=2 then 'open' else 'none' end,updated_at=now() where id=p_order_id;
 insert into public.order_status_history(order_id,previous_status,new_status,changed_by,note) values(p_order_id,'on_the_way','on_the_way',p_driver_id,'Intento de entrega '||n||' de 2 fallido: '||p_reason||case when nt is null then '' else '. '||nt end);
 if n=2 then
  insert into public.delivery_incidents(order_id,attempt_cycle,attempt_count,reason,notes,status) values(p_order_id,v.delivery_attempt_cycle,2,p_reason,nt,'open') returning id into i;
  update public.delivery_run_orders set status='skipped' where order_id=p_order_id and status='pending';
  update public.delivery_runs r set status='completed',completed_at=now(),updated_at=now()
   where r.status='in_progress' and r.id in(select run_id from public.delivery_run_orders where order_id=p_order_id)
   and not exists(select 1 from public.delivery_run_orders s where s.run_id=r.id and s.status='pending');
 end if;
 return jsonb_build_object('attempt_count',n,'attempt_limit',2,'incident_open',(n=2),'incident_id',i,'reason',p_reason);
end $$;