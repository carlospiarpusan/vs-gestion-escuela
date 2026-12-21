-- Fase 3 de rendimiento: saldos de cartera guardados.
--
-- Cartera, Informes y el resumen de inicio calculaban, en cada consulta, la suma de ingresos
-- cobrados y el pendiente más antiguo de cada matrícula (y de cada alumno de aptitud/práctica
-- sin matrícula) con un LATERAL sobre ingresos. Esta tabla guarda ese mismo resultado y un
-- trigger lo recalcula, dentro de la misma transacción, cada vez que cambia un ingreso.
--
-- Se guarda en una tabla propia para no modificar filas de alumnos ni matrículas (sus
-- updated_at, triggers de auditoría y la sincronización móvil no cambian).
--
-- obligacion_tipo = 'matricula' -> ingresos con matricula_id = obligacion_id
-- obligacion_tipo = 'alumno'    -> ingresos con alumno_id = obligacion_id y matricula_id nulo

create table if not exists public.resumen_pagos_obligacion (
  obligacion_tipo text not null check (obligacion_tipo in ('matricula', 'alumno')),
  obligacion_id uuid not null,
  total_cobrado numeric not null default 0,
  pendiente_mas_antiguo date,
  actualizado_en timestamptz not null default now(),
  primary key (obligacion_tipo, obligacion_id)
);

alter table public.resumen_pagos_obligacion enable row level security;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.resumen_pagos_obligacion from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on table public.resumen_pagos_obligacion from authenticated;
  end if;
end $$;

create or replace function public.recalcular_resumen_pagos_obligacion(
  p_tipo text,
  p_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_id is null then
    return;
  end if;

  -- Crea la fila si falta y la bloquea: dos ingresos simultáneos de la misma obligación se
  -- recalculan uno después del otro. La sentencia siguiente toma una instantánea nueva y ve
  -- el ingreso que la otra transacción ya confirmó.
  insert into public.resumen_pagos_obligacion (obligacion_tipo, obligacion_id)
  values (p_tipo, p_id)
  on conflict (obligacion_tipo, obligacion_id) do nothing;

  perform 1
  from public.resumen_pagos_obligacion
  where obligacion_tipo = p_tipo and obligacion_id = p_id
  for update;

  update public.resumen_pagos_obligacion r
  set
    total_cobrado = agg.total_cobrado,
    pendiente_mas_antiguo = agg.pendiente_mas_antiguo,
    actualizado_en = now()
  from (
    select
      coalesce(sum(case when i.estado = 'cobrado' then i.monto else 0 end), 0)::numeric as total_cobrado,
      min(case when i.estado = 'pendiente' then coalesce(i.fecha_vencimiento, i.fecha) end)::date
        as pendiente_mas_antiguo
    from public.ingresos i
    where (p_tipo = 'matricula' and i.matricula_id = p_id)
       or (p_tipo = 'alumno' and i.alumno_id = p_id and i.matricula_id is null)
  ) agg
  where r.obligacion_tipo = p_tipo and r.obligacion_id = p_id;
end;
$$;

revoke all on function public.recalcular_resumen_pagos_obligacion(text, uuid) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.recalcular_resumen_pagos_obligacion(text, uuid) from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on function public.recalcular_resumen_pagos_obligacion(text, uuid) from authenticated;
  end if;
end $$;

create or replace function public.trg_resumen_pagos_obligacion()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'UPDATE'
    and new.monto is not distinct from old.monto
    and new.estado is not distinct from old.estado
    and new.matricula_id is not distinct from old.matricula_id
    and new.alumno_id is not distinct from old.alumno_id
    and new.fecha is not distinct from old.fecha
    and new.fecha_vencimiento is not distinct from old.fecha_vencimiento then
    return null;
  end if;

  if tg_op in ('UPDATE', 'DELETE') then
    if old.matricula_id is not null then
      perform public.recalcular_resumen_pagos_obligacion('matricula', old.matricula_id);
    elsif old.alumno_id is not null then
      perform public.recalcular_resumen_pagos_obligacion('alumno', old.alumno_id);
    end if;
  end if;

  if tg_op in ('INSERT', 'UPDATE') then
    if new.matricula_id is not null then
      -- En un UPDATE que conserva la matrícula ya se recalculó con old.
      if tg_op = 'INSERT' or new.matricula_id is distinct from old.matricula_id then
        perform public.recalcular_resumen_pagos_obligacion('matricula', new.matricula_id);
      end if;
    elsif new.alumno_id is not null then
      if tg_op = 'INSERT' or old.matricula_id is not null
        or new.alumno_id is distinct from old.alumno_id then
        perform public.recalcular_resumen_pagos_obligacion('alumno', new.alumno_id);
      end if;
    end if;
  end if;

  return null;
end;
$$;

revoke all on function public.trg_resumen_pagos_obligacion() from public;

-- Crear el trigger bloquea las escrituras de ingresos hasta el COMMIT de esta migración, así
-- el recálculo inicial no compite con ingresos nuevos.
drop trigger if exists trg_resumen_pagos_obligacion on public.ingresos;
create trigger trg_resumen_pagos_obligacion
  after insert or update or delete on public.ingresos
  for each row execute function public.trg_resumen_pagos_obligacion();

insert into public.resumen_pagos_obligacion (
  obligacion_tipo, obligacion_id, total_cobrado, pendiente_mas_antiguo
)
select
  case when i.matricula_id is not null then 'matricula' else 'alumno' end,
  coalesce(i.matricula_id, i.alumno_id),
  coalesce(sum(case when i.estado = 'cobrado' then i.monto else 0 end), 0)::numeric,
  min(case when i.estado = 'pendiente' then coalesce(i.fecha_vencimiento, i.fecha) end)::date
from public.ingresos i
where i.matricula_id is not null or i.alumno_id is not null
group by 1, 2
on conflict (obligacion_tipo, obligacion_id) do update
set
  total_cobrado = excluded.total_cobrado,
  pendiente_mas_antiguo = excluded.pendiente_mas_antiguo,
  actualizado_en = now();
