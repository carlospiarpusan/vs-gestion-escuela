// @vitest-environment node
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";

const migration = readFileSync(
  new URL("../../supabase/migrations/20261221121000_resumen_pagos_obligacion.sql", import.meta.url),
  "utf8"
);

let db: PGlite;

const ids = {
  alumnoA: "10000000-0000-4000-8000-00000000000a",
  alumnoB: "10000000-0000-4000-8000-00000000000b",
  matricula1: "20000000-0000-4000-8000-000000000001",
  matricula2: "20000000-0000-4000-8000-000000000002",
};

// Mismo cálculo que hacían Cartera e Informes antes de guardar los saldos.
const LIVE_SQL = `
  select 'matricula' as tipo, m.id,
    coalesce(sum(case when i.estado='cobrado' then i.monto else 0 end),0)::numeric as total,
    min(case when i.estado='pendiente' then coalesce(i.fecha_vencimiento,i.fecha) end) as pendiente
  from matriculas_alumno m left join ingresos i on i.matricula_id = m.id group by m.id
  union all
  select 'alumno', a.id,
    coalesce(sum(case when i.estado='cobrado' then i.monto else 0 end),0)::numeric,
    min(case when i.estado='pendiente' then coalesce(i.fecha_vencimiento,i.fecha) end)
  from alumnos a left join ingresos i on i.alumno_id = a.id and i.matricula_id is null group by a.id`;

async function expectStoredEqualsLive() {
  const res = await db.query<{ diff: number }>(`
    select count(*)::int as diff from (${LIVE_SQL}) live
    left join resumen_pagos_obligacion r
      on r.obligacion_tipo = live.tipo and r.obligacion_id = live.id
    where coalesce(r.total_cobrado, 0) <> live.total
       or r.pendiente_mas_antiguo is distinct from live.pendiente`);
  expect(res.rows[0].diff).toBe(0);
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated;
    create table alumnos(id uuid primary key);
    create table matriculas_alumno(id uuid primary key, alumno_id uuid);
    create table ingresos(id uuid primary key default gen_random_uuid(), alumno_id uuid,
      matricula_id uuid, monto numeric, estado text, fecha date, fecha_vencimiento date,
      numero_factura text);
    insert into alumnos values ('${ids.alumnoA}'), ('${ids.alumnoB}');
    insert into matriculas_alumno values ('${ids.matricula1}','${ids.alumnoA}'),
      ('${ids.matricula2}','${ids.alumnoA}');
    insert into ingresos(alumno_id, matricula_id, monto, estado, fecha) values
      ('${ids.alumnoA}','${ids.matricula1}',100,'cobrado','2026-01-05'),
      ('${ids.alumnoA}','${ids.matricula1}',50,'pendiente','2026-02-01'),
      ('${ids.alumnoB}',null,70,'cobrado','2026-01-02');
  `);
  await db.exec(migration);
});

afterAll(async () => {
  await db?.close();
});

it("el recálculo inicial reproduce los saldos existentes", async () => {
  await expectStoredEqualsLive();
});

it("mantiene los saldos al crear, modificar, mover y eliminar ingresos", async () => {
  const steps = [
    `insert into ingresos(alumno_id, matricula_id, monto, estado, fecha, fecha_vencimiento)
       values ('${ids.alumnoA}','${ids.matricula1}',30,'pendiente','2026-03-01','2025-12-31')`,
    `update ingresos set estado = 'cobrado' where monto = 50`,
    `update ingresos set monto = 80 where monto = 70`,
    `update ingresos set numero_factura = 'F-1' where monto = 100`,
    `update ingresos set matricula_id = '${ids.matricula2}' where monto = 100`,
    `update ingresos set matricula_id = null where monto = 30`,
    `update ingresos set estado = 'anulado' where monto = 80`,
    `update ingresos set alumno_id = '${ids.alumnoB}' where monto = 30`,
    `delete from ingresos where monto = 50`,
    `insert into ingresos(alumno_id, matricula_id, monto, estado, fecha)
       select '${ids.alumnoB}', null, n, case when n % 2 = 0 then 'cobrado' else 'pendiente' end,
         date '2026-01-01' + n from generate_series(1, 40) n`,
    `delete from ingresos where alumno_id = '${ids.alumnoB}' and monto > 30`,
  ];
  for (const step of steps) {
    await db.exec(step);
    await expectStoredEqualsLive();
  }
});

it("no expone los saldos a clientes públicos", async () => {
  for (const role of ["anon", "authenticated"]) {
    await db.exec(`set role ${role}`);
    await expect(db.query("select * from resumen_pagos_obligacion")).rejects.toThrow();
    await db.exec("reset role");
  }
});
