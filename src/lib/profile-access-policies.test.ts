// @vitest-environment node
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";

const instructor = "10000000-0000-4000-8000-000000000001";
const inactiveInstructor = "10000000-0000-4000-8000-000000000002";
const tramitador = "10000000-0000-4000-8000-000000000003";
const inactiveTramitador = "10000000-0000-4000-8000-000000000004";
const student = "10000000-0000-4000-8000-000000000005";

const migrations = [
  "20261212222609_restore_instructor_own_profile_read.sql",
  "20261212223249_restore_tramitador_own_profile_read.sql",
].map((name) =>
  readFileSync(new URL(`../../supabase/migrations/${name}`, import.meta.url), "utf8")
);

let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role authenticated;
    create role anon;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated, anon;

    create table public.perfiles (id uuid primary key, rol text not null, activo boolean);
    insert into public.perfiles values
      ('${instructor}', 'instructor', true),
      ('${inactiveInstructor}', 'instructor', false),
      ('${tramitador}', 'tramitador', true),
      ('${inactiveTramitador}', 'tramitador', false),
      ('${student}', 'alumno', true);
    alter table public.perfiles enable row level security;
    grant select on public.perfiles to authenticated, anon;
    create policy student_self_profile on public.perfiles for select to authenticated
      using (id = (select auth.uid()) and rol = 'alumno' and activo is true);
  `);
});

afterAll(async () => {
  await db?.close();
});

async function visibleProfiles(id: string, role: "authenticated" | "anon" = "authenticated") {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
  await db.exec(`set role ${role}`);
  try {
    const result = await db.query<{ id: string }>("select id from public.perfiles order by id");
    return result.rows.map(({ id }) => id);
  } finally {
    await db.exec("reset role");
  }
}

it("restores only each active instructor or tramitador's own profile and can run again", async () => {
  expect(await visibleProfiles(instructor)).toEqual([]);
  expect(await visibleProfiles(tramitador)).toEqual([]);

  for (const migration of [...migrations, ...migrations]) {
    await db.exec(migration);
  }

  expect(await visibleProfiles(instructor)).toEqual([instructor]);
  expect(await visibleProfiles(tramitador)).toEqual([tramitador]);
  expect(await visibleProfiles(inactiveInstructor)).toEqual([]);
  expect(await visibleProfiles(inactiveTramitador)).toEqual([]);
  expect(await visibleProfiles(student)).toEqual([student]);
  expect(await visibleProfiles(instructor, "anon")).toEqual([]);
  expect(await visibleProfiles(tramitador, "anon")).toEqual([]);
});
