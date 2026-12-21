// @vitest-environment node
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { GET } from "./route";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), query: vi.fn() }));
vi.mock("@/lib/api-auth", async (original) => ({
  ...(await original<typeof import("@/lib/api-auth")>()),
  authorizeApiRequest: mocks.auth,
}));
vi.mock("@/lib/server-db", () => ({ getServerDbPool: () => ({ query: mocks.query }) }));

const school = "10000000-0000-4000-8000-000000000001";
const branch = "10000000-0000-4000-8000-000000000002";
let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create table alumnos(id uuid primary key,escuela_id uuid,sede_id uuid,nombre text,apellidos text,dni text,tipo_registro text default 'regular',estado text default 'activo',categorias text[],valor_total numeric,fecha_inscripcion date,numero_contrato text,created_at timestamptz default now());
    create table matriculas_alumno(id uuid primary key,escuela_id uuid,sede_id uuid,alumno_id uuid,numero_contrato text,categorias text[],valor_total numeric,fecha_inscripcion date,estado text default 'activo',created_at timestamptz default now());
    create table ingresos(id uuid default gen_random_uuid(),escuela_id uuid,sede_id uuid,alumno_id uuid,matricula_id uuid,categoria text,concepto text,monto numeric,estado text,metodo_pago text,numero_factura text,fecha date,fecha_vencimiento date,created_at timestamptz default now());
    create table gastos(id uuid default gen_random_uuid(),escuela_id uuid,sede_id uuid,categoria text,concepto text,monto numeric,estado_pago text,metodo_pago text,numero_factura text,fecha date,fecha_vencimiento date,recurrente boolean default false,proveedor text,notas text,created_at timestamptz);
    -- 2.300 ingresos con la misma fecha y hora: con offset los empates podían repetirse u omitirse.
    insert into ingresos(escuela_id,sede_id,categoria,concepto,monto,estado,metodo_pago,fecha,created_at)
      select '${school}','${branch}','otros','Ingreso '||n,n,'cobrado','efectivo','2026-10-05','2026-10-05T10:00:00Z'
      from generate_series(1,2300) n;
    -- Gastos antiguos sin created_at también deben exportarse.
    insert into gastos(escuela_id,sede_id,categoria,concepto,monto,estado_pago,metodo_pago,fecha,created_at)
      select '${school}','${branch}','otros','Gasto '||n,n,'pagado','efectivo',('2026-10-0'||(1 + n % 9))::date,null
      from generate_series(1,40) n;
  `);
  await db.exec(
    readFileSync(
      new URL(
        "../../../../../supabase/migrations/20261221121000_resumen_pagos_obligacion.sql",
        import.meta.url
      ),
      "utf8"
    )
  );
  mocks.auth.mockResolvedValue({
    ok: true,
    perfil: { id: school, rol: "admin_escuela", escuela_id: school, sede_id: null, activo: true },
  });
  mocks.query.mockImplementation((sql: string, values?: unknown[]) => db.query(sql, values));
}, 20000);

afterAll(async () => {
  await db?.close();
});

it("exporta todas las filas una sola vez, en orden, aunque compartan fecha y hora", async () => {
  const response = await GET(
    new Request(
      "https://example.com/api/reportes/contables?format=csv&from=2026-10-01&to=2026-10-31"
    )
  );
  expect(response.status).toBe(200);
  const lines = (await response.text()).trim().split("\n").slice(1);
  expect(lines).toHaveLength(2340);
  expect(new Set(lines).size).toBe(2340);

  const ingresos = lines.filter((line) => line.includes('"Ingreso"'));
  expect(ingresos).toHaveLength(2300);
  const dates = lines.map((line) => line.slice(1, 11));
  expect([...dates].sort().reverse()).toEqual(dates);

  // Lotes de 1.000: tres lecturas del libro, ninguna con OFFSET.
  const ledgerReads = mocks.query.mock.calls
    .map(([sql]) => String(sql))
    .filter((sql) => sql.includes("_k_fecha"));
  expect(ledgerReads).toHaveLength(3);
  expect(ledgerReads.some((sql) => /\boffset\b/i.test(sql))).toBe(false);
});
