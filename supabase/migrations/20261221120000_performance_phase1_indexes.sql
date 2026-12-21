-- Fase 1 de rendimiento.
-- 1) Versiona la tabla de límites de peticiones que antes solo creaba el servidor en tiempo
--    de ejecución. Es idempotente: en producción la tabla ya existe.
create table if not exists public.api_rate_limits (
  key text primary key,
  count integer not null,
  reset_at timestamptz not null
);
create index if not exists api_rate_limits_reset_at_idx on public.api_rate_limits (reset_at);
alter table public.api_rate_limits enable row level security;
revoke all on table public.api_rate_limits from anon, authenticated;

-- 2) Horas: las lecturas filtran por escuela + rango de fechas (y sede para roles de sede).
--    Antes solo existían índices de una columna.
create index if not exists horas_trabajo_escuela_fecha_idx
  on public.horas_trabajo (escuela_id, fecha);
create index if not exists horas_trabajo_escuela_sede_fecha_idx
  on public.horas_trabajo (escuela_id, sede_id, fecha);
