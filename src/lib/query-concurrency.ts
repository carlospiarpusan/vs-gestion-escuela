import type { Pool } from "pg";

/**
 * Limita cuántas consultas de una misma petición usan el pool a la vez. Un informe lanza
 * ~20 consultas en paralelo; sin límite ocuparía todas las conexiones de la instancia y las
 * peticiones de otros usuarios esperarían en cola. Devuelve un Pool cuyo `query` respeta el
 * límite; el resto de métodos delega en el pool original.
 */
export function withQueryConcurrency(pool: Pool, limit: number): Pool {
  const maxActive = Math.max(1, Math.floor(limit));
  let active = 0;
  const waiting: Array<() => void> = [];

  const acquire = () =>
    new Promise<void>((resolve) => {
      if (active < maxActive) {
        active += 1;
        resolve();
        return;
      }
      waiting.push(() => {
        active += 1;
        resolve();
      });
    });

  const release = () => {
    active -= 1;
    waiting.shift()?.();
  };

  const limitedQuery = async (...args: unknown[]) => {
    await acquire();
    try {
      return await (pool.query as (...queryArgs: unknown[]) => Promise<unknown>)(...args);
    } finally {
      release();
    }
  };

  return new Proxy(pool, {
    get(target, property, receiver) {
      if (property === "query") return limitedQuery;
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
