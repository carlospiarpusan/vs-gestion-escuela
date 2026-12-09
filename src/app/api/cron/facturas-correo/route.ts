import { NextResponse } from "next/server";
import { withCronLock } from "@/lib/cron-lock";
import { getServerDbPool } from "@/lib/server-db";
import { syncAllActiveEmailInvoiceIntegrations } from "@/lib/email-invoice-sync";

export const runtime = "nodejs";
export const maxDuration = 300;

const CRON_LOCK_KEY = 36036;

function isAuthorizedCronRequest(request: Request) {
  const expectedSecret = process.env.CRON_SECRET;
  if (!expectedSecret) {
    console.error("[CRON facturas-correo] CRON_SECRET no está configurado.");
    return false;
  }

  const authHeader = request.headers.get("authorization");
  return authHeader === `Bearer ${expectedSecret}`;
}

export async function GET(request: Request) {
  if (!isAuthorizedCronRequest(request)) {
    return NextResponse.json({ error: "No autorizado." }, { status: 401 });
  }

  try {
    const run = await withCronLock(getServerDbPool(), CRON_LOCK_KEY, () =>
      syncAllActiveEmailInvoiceIntegrations()
    );
    if (!run.acquired) {
      return NextResponse.json({ ok: true, skipped: true, reason: "sync_already_running" });
    }
    return NextResponse.json({ ok: true, results: run.value });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "No se pudo ejecutar la sincronizacion automatica.",
      },
      { status: 500 }
    );
  }
}
