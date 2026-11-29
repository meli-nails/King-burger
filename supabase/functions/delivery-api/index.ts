const URL=(Deno.env.get("SUPABASE_URL")||"").replace(/\/$/,"");
const SECRET=JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS")||"{}").default||Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"";
const PUBLIC=JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS")||"{}").default||Deno.env.get("SUPABASE_ANON_KEY")||"";
const CORS={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
function out(d,s=200){return new Response(JSON.stringify(d),{status:s,headers:{...CORS,"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});}
async function db(path,method="GET",body=null,prefer=""){const h={apikey:SECRET,Authorization:"Bearer "+SECRET,"Content-Type":"application/json"};if(prefer)h.Prefer=prefer;const r=await fetch(URL+"/rest/v1/"+path,{method,headers:h,body:body===null?undefined:JSON.stringify(body)});const t=await r.text();let d=null;try{d=t?JSON.parse(t):null}catch{d=t}if(!r.ok)throw new Error((d&&d.message)||"database_error");return d;}
async function user(req){const token=(req.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");if(!token)throw new Error("unauthorized");const r=await fetch(URL+"/auth/v1/user",{headers:{apikey:PUBLIC,Authorization:"Bearer "+token}});if(!r.ok)throw new Error("unauthorized");return await r.json();}
async function driver(req){const u=await user(req);const rows=await db("delivery_drivers?user_id=eq."+encodeURIComponent(u.id)+"&is_active=eq.true&select=user_id,display_name,phone,is_active&limit=1");if(!rows.length)throw new Error("forbidden");return rows[0];}
const orderSelect="id,order_number,order_status,customer_name,customer_phone,delivery_address,neighborhood,address_reference,total,delivery_latitude,delivery_longitude,created_at,payment_method,payment_status,delivery_attempt_count,delivery_attempt_cycle,delivery_arrived_at,delivery_incident_status,delivery_returned_at";
function validId(v){return typeof v==="string"&&/^[0-9a-f-]{36}$/i.test(v);}
async function broadcast(topic,payload){try{const r=await fetch(URL+"/realtime/v1/api/broadcast",{method:"POST",headers:{apikey:SECRET,Authorization:"Bearer "+SECRET,"Content-Type":"application/json"},body:JSON.stringify({messages:[{topic,event:"location",payload}]})});return r.ok;}catch{return false;}}
async function history(orderId,oldStatus,newStatus,driverId,note){await db("order_status_history","POST",{order_id:orderId,previous_status:oldStatus,new_status:newStatus,changed_by:driverId,note},"return=minimal");}

async function deliveryCode(orderId,tokenHash,cycle=1){
 const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(SECRET),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const sig=new Uint8Array(await crypto.subtle.sign("HMAC",key,new TextEncoder().encode("king-burger-delivery-v1:"+orderId+":"+cycle+":"+tokenHash)));
 const hex=[...sig].map(x=>x.toString(16).padStart(2,"0")).join("");
 return String(BigInt("0x"+hex.slice(0,12))%1000000n).padStart(6,"0");
}
function sameCode(a,b){const x=String(a||""),y=String(b||"");let d=x.length^y.length;for(let i=0;i<Math.max(x.length,y.length);i++)d|=(x.charCodeAt(i)||0)^(y.charCodeAt(i)||0);return d===0;}

async function run(b,d){
 const op=b.action;
 if(op==="me")return out({driver:d});
 if(op==="orders"){
  const [available,mine,runs]=await Promise.all([
   Promise.resolve([]),
   db("orders?select="+orderSelect+"&assigned_driver_id=eq."+encodeURIComponent(d.user_id)+"&order_status=in.(ready,on_the_way)&order=created_at.asc&limit=50"),
   db("delivery_runs?select=id,status,created_at,started_at,delivery_run_orders(id,order_id,stop_order,status,orders("+orderSelect+"))&driver_id=eq."+encodeURIComponent(d.user_id)+"&status=in.(assigned,in_progress)&order=created_at.asc")
  ]);
  return out({available,mine,runs});
 }
 if(op==="claim_order")return out({error:"La asignación de pedidos la realiza administración."},403);
  if(op==="start_run"){
  const id=b.run_id;if(!validId(id))return out({error:"Recorrido inválido."},400);
  const runs=await db("delivery_runs?id=eq."+encodeURIComponent(id)+"&driver_id=eq."+encodeURIComponent(d.user_id)+"&status=eq.assigned&select=id,status");
  if(!runs.length)return out({error:"El recorrido no está disponible para iniciar."},409);
  const stops=await db("delivery_run_orders?select=id,order_id,stop_order,status,orders("+orderSelect+")&run_id=eq."+encodeURIComponent(id)+"&status=eq.pending&order=stop_order.asc");
  if(!stops.length)return out({error:"Este recorrido no tiene entregas pendientes."},409);
  const now=new Date().toISOString();
  await db("delivery_runs?id=eq."+encodeURIComponent(id),"PATCH",{status:"in_progress",started_at:now,updated_at:now},"return=representation");
  for(const stop of stops){
   const order=stop.orders;if(!order)continue;
   if(order.order_status==="ready"){
    const updated=await db("orders?id=eq."+encodeURIComponent(order.id)+"&assigned_driver_id=eq."+encodeURIComponent(d.user_id)+"&order_status=eq.ready","PATCH",{order_status:"on_the_way",delivery_started_at:now,updated_at:now},"return=representation");
    if(updated?.length)await history(order.id,"ready","on_the_way",d.user_id,"El repartidor inició el recorrido múltiple");
   }
  }
  return out({ok:true,run_id:id,first_order_id:stops[0].order_id});
 }
 if(op==="reorder_run"){const runId=b.run_id,ids=Array.isArray(b.order_ids)?b.order_ids:[];if(!validId(runId)||ids.length<1||ids.length>15||ids.some(x=>!validId(x))||new Set(ids).size!==ids.length)return out({error:"Orden de paradas inválido."},400);const run=await db("delivery_runs?id=eq."+encodeURIComponent(runId)+"&driver_id=eq."+encodeURIComponent(d.user_id)+"&status=in.(assigned,in_progress)&select=id");if(!run.length)return out({error:"No encontramos ese recorrido activo."},403);const current=await db("delivery_run_orders?run_id=eq."+encodeURIComponent(runId)+"&status=eq.pending&select=id,order_id,stop_order&order=stop_order.asc");if(current.length!==ids.length||current.some(x=>!ids.includes(x.order_id)))return out({error:"Las paradas cambiaron. Actualizá el recorrido."},409);const delivered=await db("delivery_run_orders?run_id=eq."+encodeURIComponent(runId)+"&status=eq.delivered&select=id&limit=50");const offset=100+current.length;for(let i=0;i<ids.length;i++){const row=current.find(x=>x.order_id===ids[i]);await db("delivery_run_orders?id=eq."+encodeURIComponent(row.id),"PATCH",{stop_order:offset+i},"return=minimal");}for(let i=0;i<ids.length;i++){const row=current.find(x=>x.order_id===ids[i]);await db("delivery_run_orders?id=eq."+encodeURIComponent(row.id),"PATCH",{stop_order:delivered.length+i+1},"return=minimal");}return out({ok:true,order_ids:ids});} if(op==="finish_stop"){
  const runId=b.run_id,orderId=b.order_id;if(!validId(runId)||!validId(orderId))return out({error:"Parada inválida."},400);
  const runs=await db("delivery_runs?id=eq."+encodeURIComponent(runId)+"&driver_id=eq."+encodeURIComponent(d.user_id)+"&status=eq.in_progress&select=id");
  if(!runs.length)return out({error:"No hay un recorrido activo para esta cuenta."},403);
  const stop=await db("delivery_run_orders?run_id=eq."+encodeURIComponent(runId)+"&order_id=eq."+encodeURIComponent(orderId)+"&status=eq.pending&select=id,stop_order&limit=1");
  if(!stop.length)return out({error:"Esta parada ya fue entregada o no pertenece al recorrido."},409);
  const earlier=await db("delivery_run_orders?run_id=eq."+encodeURIComponent(runId)+"&status=eq.pending&stop_order=lt."+stop[0].stop_order+"&select=id&limit=1");
  if(earlier.length)return out({error:"Primero completá la entrega anterior para mantener el orden del recorrido."},409);
  const current=await db("orders?id=eq."+encodeURIComponent(orderId)+"&assigned_driver_id=eq."+encodeURIComponent(d.user_id)+"&order_status=eq.on_the_way&select=id,order_status,tracking_token_hash,delivery_attempt_cycle,payment_method,total,delivery_incident_status&limit=1");
  if(!current.length)return out({error:"El pedido no está activo en este recorrido."},409);
  if(current[0].delivery_incident_status==="open")return out({error:"Este pedido tiene una incidencia abierta. Esperá a administración."},409);
  const expected=await deliveryCode(orderId,current[0].tracking_token_hash,current[0].delivery_attempt_cycle);
  if(!sameCode(b.delivery_code,expected))return out({error:"El código de entrega es incorrecto."},403);
  if(current[0].payment_method==="cash"&&b.cash_collected!==true)return out({error:"Confirmá que recibiste el efectivo antes de cerrar la entrega."},409);
  const now=new Date().toISOString(),patch={order_status:"delivered",delivered_at:now,updated_at:now};
  if(current[0].payment_method==="cash")patch.payment_status="paid";
  const updated=await db("orders?id=eq."+encodeURIComponent(orderId)+"&assigned_driver_id=eq."+encodeURIComponent(d.user_id)+"&order_status=eq.on_the_way","PATCH",patch,"return=representation");
  if(!updated.length)return out({error:"No se pudo confirmar la entrega."},409);
  await db("delivery_run_orders?id=eq."+encodeURIComponent(stop[0].id),"PATCH",{status:"delivered",delivered_at:now},"return=minimal");
  await history(orderId,"on_the_way","delivered",d.user_id,current[0].payment_method==="cash"?"Entrega completada con OTP; efectivo cobrado por repartidor":"Entrega completada con código OTP");
  const remaining=await db("delivery_run_orders?run_id=eq."+encodeURIComponent(runId)+"&status=eq.pending&select=id&limit=1");
  if(!remaining.length)await db("delivery_runs?id=eq."+encodeURIComponent(runId),"PATCH",{status:"completed",completed_at:now,updated_at:now},"return=minimal");
  return out({ok:true,order:updated[0],run_completed:!remaining.length});
 }
 if(op==="start_delivery"||op==="finish_delivery"){
  const id=b.order_id;if(!validId(id))return out({error:"Pedido inválido."},400);
  const current=await db("orders?id=eq."+encodeURIComponent(id)+"&assigned_driver_id=eq."+encodeURIComponent(d.user_id)+"&select=id,order_status,tracking_token_hash,delivery_attempt_cycle,payment_method,total,delivery_incident_status&limit=1");
  if(!current.length)return out({error:"Ese pedido no está asignado a tu cuenta."},403);
  const old=current[0].order_status,next=op==="start_delivery"?"on_the_way":"delivered";
  if((old!=="ready"||next!=="on_the_way")&&(old!=="on_the_way"||next!=="delivered"))return out({error:"El estado de este pedido ya cambió."},409);
  if(next==="delivered"){
    if(current[0].delivery_incident_status==="open")return out({error:"Este pedido tiene una incidencia abierta. Esperá a administración."},409);
    const expected=await deliveryCode(id,current[0].tracking_token_hash,current[0].delivery_attempt_cycle);
    if(!sameCode(b.delivery_code,expected))return out({error:"El código de entrega es incorrecto."},403);
    if(current[0].payment_method==="cash"&&b.cash_collected!==true)return out({error:"Confirmá que recibiste el efectivo antes de cerrar la entrega."},409);
  }
  const now=new Date().toISOString(),patch={order_status:next,updated_at:now};if(next==="on_the_way")patch.delivery_started_at=now;if(next==="delivered"){patch.delivered_at=now;if(current[0].payment_method==="cash")patch.payment_status="paid";}
  const rows=await db("orders?id=eq."+encodeURIComponent(id)+"&assigned_driver_id=eq."+encodeURIComponent(d.user_id)+"&order_status=eq."+old,"PATCH",patch,"return=representation");
  if(!rows.length)return out({error:"No se pudo actualizar el pedido."},409);
  await history(id,old,next,d.user_id,next==="on_the_way"?"Repartidor inició la entrega":(current[0].payment_method==="cash"?"Entrega completada con OTP; efectivo cobrado por repartidor":"Entrega completada con código OTP"));return out({order:rows[0]});
 }
 
 if(op==="arrive_delivery"){
  const id=b.order_id;if(!validId(id))return out({error:"Pedido inválido."},400);
  try{const result=await db("rpc/mark_delivery_arrival","POST",{p_order_id:id,p_driver_id:d.user_id});return out({ok:true,...result});}
  catch(e){const m=String(e.message||"");const messages={driver_not_assigned:"Este pedido no está asignado a tu cuenta.",order_not_in_delivery:"El pedido no está en estado de entrega.",delivery_incident_open:"Hay una incidencia abierta. Esperá a administración."};return out({error:messages[m]||"No se pudo registrar tu llegada."},409);}
 }
 if(op==="register_delivery_failure"){
  const id=b.order_id;if(!validId(id))return out({error:"Pedido inválido."},400);
  try{const result=await db("rpc/register_delivery_failure","POST",{p_order_id:id,p_driver_id:d.user_id,p_reason:b.reason,p_notes:typeof b.notes==="string"?b.notes.slice(0,500):null});return out({ok:true,...result,message:result.incident_open?"Se agotaron los dos intentos. Administración recibió la incidencia.":"Primer intento registrado. Podés realizar un segundo intento."});}
  catch(e){const m=String(e.message||"");const messages={driver_not_assigned:"Este pedido no está asignado a tu cuenta.",order_not_in_delivery:"El pedido no está en estado de entrega.",delivery_incident_open:"La incidencia ya está en manos de administración.",arrival_not_registered:"Primero registrá tu llegada al domicilio.",delivery_wait_not_elapsed:"Todavía no se cumplieron los 5 minutos de espera.",delivery_attempt_limit_reached:"Ya agotaste los dos intentos.",invalid_delivery_failure_reason:"Seleccioná un motivo válido."};return out({error:messages[m]||"No se pudo registrar el intento fallido."},409);}
 }
 if(op==="location"){
  const lat=Number(b.latitude),lng=Number(b.longitude),accuracy=b.accuracy==null?null:Number(b.accuracy);
  if(!Number.isFinite(lat)||lat< -90||lat>90||!Number.isFinite(lng)||lng< -180||lng>180||accuracy!==null&&(!Number.isFinite(accuracy)||accuracy<0||accuracy>10000))return out({error:"Coordenadas inválidas."},400);
  const now=new Date().toISOString();let targets=[];
  if(validId(b.run_id)){
   const run=await db("delivery_runs?id=eq."+encodeURIComponent(b.run_id)+"&driver_id=eq."+encodeURIComponent(d.user_id)+"&status=eq.in_progress&select=id");
   if(!run.length)return out({error:"No hay un recorrido activo."},403);
   targets=await db("delivery_run_orders?select=orders(id,tracking_token_hash,delivery_incident_status)&run_id=eq."+encodeURIComponent(b.run_id)+"&status=eq.pending");
   targets=targets.map(x=>x.orders).filter(x=>x&&x.delivery_incident_status!=="open");
  }else if(validId(b.order_id)){
   const rows=await db("orders?id=eq."+encodeURIComponent(b.order_id)+"&assigned_driver_id=eq."+encodeURIComponent(d.user_id)+"&order_status=eq.on_the_way&delivery_incident_status=neq.open&select=id,tracking_token_hash&limit=1");
   targets=rows;
  }else return out({error:"Recorrido inválido."},400);
  if(!targets.length)return out({error:"No hay entregas pendientes en este recorrido."},409);
  const ids=targets.map(x=>x.id).filter(validId);
  await db("orders?id=in.("+ids.join(",")+")","PATCH",{driver_location_latitude:lat,driver_location_longitude:lng,driver_location_accuracy:accuracy,driver_location_updated_at:now,updated_at:now},"return=minimal");
  let sent=0;for(const target of targets){if(target.tracking_token_hash&&await broadcast("kb-track-"+target.tracking_token_hash,{latitude:lat,longitude:lng,accuracy,updated_at:now}))sent++;}
  return out({ok:true,updated_at:now,tracked_orders:targets.length,realtime_delivered:sent});
 }
 return out({error:"Acción no reconocida."},404);
}
Deno.serve(async(req)=>{if(req.method==="OPTIONS")return new Response("ok",{headers:CORS});try{const d=await driver(req);const b=await req.json().catch(()=>({}));return await run(b,d);}catch(e){const m=String(e.message||"");if(m==="unauthorized")return out({error:"Iniciá sesión nuevamente."},401);if(m==="forbidden")return out({error:"Tu usuario no está habilitado como repartidor."},403);console.error(e);return out({error:"No se pudo completar la operación del repartidor."},500);}});
