import { NextResponse } from "next/server";
import {
  processDueSchoolSubscriptions,
  reconcileSchoolPaymentAttemptByReference,
  reconcileSchoolPaymentAttemptByTransactionId,
  touchPendingAttempt,
} from "@/lib/school-subscription-service";
import { withCronLock } from "@/lib/cron-lock";
import { getServerDbPool } from "@/lib/server-db";

export const runtime = "nodejs";

const CRON_LOCK_KEY = 36037;

function isAuthorizedCronRequest(request: Request) {
  const expectedSecret = process.env.CRON_SECRET;
  if (!expectedSecret) {
    console.error("[CRON suscripciones] CRON_SECRET no está configurado.");
    return false;
  }

  return request.headers.get("authorization") === `Bearer ${expectedSecret}`;
}

export async function GET(request: Request) {
  if (!isAuthorizedCronRequest(request)) {
    return NextResponse.json({ error: "No autorizado." }, { status: 401 });
  }

  const pool = getServerDbPool();

  try {
    const run = await withCronLock(pool, CRON_LOCK_KEY, async () => {
      const pendingAttemptsRes = await pool.query<{
        id: string;
        reference: string;
        wompi_transaction_id: string | null;
      }>(
        `
          select id, reference, wompi_transaction_id
          from public.school_payment_attempts
          where status = 'pending'
          order by updated_at asc
          limit 20
        `
      );

      const reconciled: string[] = [];
      const failed: string[] = [];
      for (const row of pendingAttemptsRes.rows) {
        try {
          if (row.wompi_transaction_id) {
            await reconcileSchoolPaymentAttemptByTransactionId(pool, row.wompi_transaction_id);
          } else {
            await reconcileSchoolPaymentAttemptByReference(pool, row.reference);
          }
          reconciled.push(row.reference);
        } catch (error) {
          console.error(`[CRON suscripciones] No se pudo conciliar ${row.reference}:`, error);
          failed.push(row.reference);
          await touchPendingAttempt(pool, row.id).catch(() => undefined);
        }
      }

      const summary = await processDueSchoolSubscriptions(pool);
      return { summary, reconciled, failed };
    });

    if (!run.acquired) {
      return NextResponse.json({ ok: true, skipped: true, reason: "subscriptions_cron_locked" });
    }
    return NextResponse.json({ ok: true, ...run.value });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "No se pudo ejecutar el cron de suscripciones.",
      },
      { status: 500 }
    );
  }
}
