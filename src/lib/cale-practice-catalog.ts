import "server-only";
import type { Pool } from "pg";

export type CalePracticeCatalogRow = {
  id: string;
  categoria_id: string | null;
  categoria_nombre: string | null;
};

export type CalePracticeQuestionRow = {
  id: string;
  categoria_id: string | null;
  categoria_nombre: string | null;
  pregunta: string;
  imagen_url: string | null;
  opcion_a: string | null;
  opcion_b: string | null;
  opcion_c: string | null;
  opcion_d: string | null;
};

const CATALOG_TTL_MS = 5 * 60 * 1000;

type CatalogEntry = { expiresAt: number; promise: Promise<CalePracticeCatalogRow[]> };

declare global {
  var __autoescuelaCaleCatalogCache: Map<string, CatalogEntry> | undefined;
}

function getCache() {
  if (!global.__autoescuelaCaleCatalogCache) {
    global.__autoescuelaCaleCatalogCache = new Map();
  }
  return global.__autoescuelaCaleCatalogCache;
}

/**
 * Catálogo liviano (id + núcleo) de las preguntas activas del banco. Se lee por SQL directo,
 * sin el tope de filas de PostgREST, y se reutiliza unos minutos por instancia: cada simulacro
 * solo necesita después una consulta para el contenido de sus 40 preguntas.
 */
export function loadCalePracticeCatalog(
  pool: Pick<Pool, "query">,
  source: string,
  categoryId: string | null
): Promise<CalePracticeCatalogRow[]> {
  const cache = getCache();
  const key = `${source}:${categoryId || "*"}`;
  const now = Date.now();
  const cached = cache.get(key);
  if (cached && cached.expiresAt > now) return cached.promise;

  const promise = pool
    .query<CalePracticeCatalogRow>(
      `
        select p.id, p.categoria_id, c.nombre as categoria_nombre
        from public.preguntas_examen p
        left join public.categorias_examen c
          on c.id = p.categoria_id and c.fuente = $1
        where p.fuente = $1
          and p.activa = true
          and ($2::uuid is null or p.categoria_id = $2::uuid)
      `,
      [source, categoryId]
    )
    .then((result) => result.rows);

  cache.set(key, { expiresAt: now + CATALOG_TTL_MS, promise });
  promise.catch(() => {
    if (cache.get(key)?.promise === promise) cache.delete(key);
  });
  return promise;
}

export function invalidateCalePracticeCatalog() {
  getCache().clear();
}

export async function loadCalePracticeQuestions(
  pool: Pick<Pool, "query">,
  source: string,
  ids: string[]
) {
  if (ids.length === 0) return [];
  const result = await pool.query<CalePracticeQuestionRow>(
    `
      select
        p.id, p.categoria_id, c.nombre as categoria_nombre,
        p.pregunta, p.imagen_url, p.opcion_a, p.opcion_b, p.opcion_c, p.opcion_d
      from public.preguntas_examen p
      left join public.categorias_examen c on c.id = p.categoria_id
      where p.id = any($1::uuid[])
        and p.fuente = $2
        and p.activa = true
    `,
    [ids, source]
  );
  return result.rows;
}
