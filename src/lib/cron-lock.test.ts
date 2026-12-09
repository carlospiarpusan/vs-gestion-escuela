import { describe, expect, it, vi } from "vitest";
import { withCronLock } from "./cron-lock";

function fakePool(locked: boolean) {
  const queries: string[] = [];
  const client = {
    query: vi.fn(async (sql: string) => {
      queries.push(sql);
      return { rows: sql.includes("advisory") ? [{ locked }] : [] };
    }),
    release: vi.fn(),
  };
  return { pool: { connect: vi.fn(async () => client) }, client, queries };
}

describe("withCronLock", () => {
  it("runs the task inside a transaction-scoped lock and always ends the transaction", async () => {
    const { pool, client, queries } = fakePool(true);
    const result = await withCronLock(pool as never, 1, async () => "done");

    expect(result).toEqual({ acquired: true, value: "done" });
    expect(queries[0]).toBe("begin");
    expect(queries[1]).toContain("pg_try_advisory_xact_lock");
    expect(queries.at(-1)).toBe("rollback");
    expect(queries.join(" ")).not.toContain("pg_advisory_unlock");
    expect(client.release).toHaveBeenCalledOnce();
  });

  it("skips the task when another run holds the lock", async () => {
    const { pool, client } = fakePool(false);
    const task = vi.fn();
    expect(await withCronLock(pool as never, 1, task)).toEqual({ acquired: false });
    expect(task).not.toHaveBeenCalled();
    expect(client.release).toHaveBeenCalledOnce();
  });

  it("releases the connection when the task fails", async () => {
    const { pool, client, queries } = fakePool(true);
    await expect(
      withCronLock(pool as never, 1, async () => {
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");
    expect(queries.at(-1)).toBe("rollback");
    expect(client.release).toHaveBeenCalledOnce();
  });
});
