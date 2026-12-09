import type { Pool } from "pg";

export type CronLockResult<T> = { acquired: false } | { acquired: true; value: T };

/**
 * Runs `task` only if no other instance holds `lockKey`.
 *
 * Uses a transaction-scoped advisory lock held on a dedicated connection, so the lock is
 * released by COMMIT/ROLLBACK on the same backend. Session-level locks
 * (pg_try_advisory_lock + pg_advisory_unlock) leak when the database is reached through a
 * transaction pooler, because lock and unlock can run on different backends.
 */
export async function withCronLock<T>(
  pool: Pick<Pool, "connect">,
  lockKey: number,
  task: () => Promise<T>
): Promise<CronLockResult<T>> {
  const client = await pool.connect();
  let inTransaction = false;
  try {
    await client.query("begin");
    inTransaction = true;
    const lockRes = await client.query<{ locked: boolean }>(
      "select pg_try_advisory_xact_lock($1) as locked",
      [lockKey]
    );
    if (!lockRes.rows[0]?.locked) return { acquired: false };
    return { acquired: true, value: await task() };
  } finally {
    if (inTransaction) await client.query("rollback").catch(() => undefined);
    client.release();
  }
}
