// @vitest-environment node
import { expect, it } from "vitest";
import type { Pool } from "pg";
import { withQueryConcurrency } from "./query-concurrency";

it("limita las consultas simultáneas de una petición y conserva resultados y errores", async () => {
  let active = 0;
  let peak = 0;
  const pool = {
    totalCount: 6,
    query: async (sql: string) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      if (sql === "fail") throw new Error("boom");
      return { rows: [{ sql }] };
    },
  } as unknown as Pool;

  const limited = withQueryConcurrency(pool, 3);
  const results = await Promise.allSettled(
    Array.from({ length: 12 }, (_, index) => limited.query(index === 4 ? "fail" : `q${index}`))
  );

  expect(peak).toBe(3);
  expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
  expect(results[0]).toEqual({ status: "fulfilled", value: { rows: [{ sql: "q0" }] } });
  expect(limited.totalCount).toBe(6);
});
