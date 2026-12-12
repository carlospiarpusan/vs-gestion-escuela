import "server-only";

import { createHash } from "node:crypto";
import { buildSupabaseAdminClient } from "@/lib/api-auth";
import { signPasswordRecoveryLink } from "@/lib/password-recovery-server";
import { getRateLimitKey, rateLimit } from "@/lib/rate-limit";
import { getSiteUrl } from "@/lib/site-metadata";

export function getPasswordRecoveryEmailConfig() {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const domain = process.env.RESEND_EMAIL_DOMAIN?.trim();
  return apiKey && domain ? { apiKey, domain } : null;
}

export async function sendPasswordRecoveryEmail(
  email: string,
  request: Request,
  secret: string,
  config: { apiKey: string; domain: string }
) {
  try {
    const ipLimit = await rateLimit(getRateLimitKey(request, "password-recovery"), 10, 15 * 60_000);
    if (!ipLimit.ok) return;

    const emailKey = createHash("sha256").update(email).digest("hex");
    const emailLimit = await rateLimit(`password-recovery-email:${emailKey}`, 3, 60 * 60_000);
    if (!emailLimit.ok) return;

    const supabase = buildSupabaseAdminClient();
    const { data, error } = await supabase.auth.admin.generateLink({ type: "recovery", email });
    if (error) {
      if (error.status !== 404) {
        console.warn("[password-recovery] Supabase rechazó la solicitud", error.code, error.status);
      }
      return;
    }

    const tokenHash = data.properties.hashed_token;
    const link = new URL("/recuperar-contrasena/enlace", getSiteUrl());
    // El fragmento conserva el token fuera de la solicitud GET y de sus registros de acceso.
    link.hash = new URLSearchParams({
      token_hash: tokenHash,
      proof: signPasswordRecoveryLink(tokenHash, secret),
    }).toString();

    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: `ConduSoft <cuentas@${config.domain}>`,
        to: [email],
        subject: "Recupera tu contraseña de ConduSoft",
        text: `Abre este enlace en el navegador donde solicitaste el cambio:\n\n${link.href}\n\nSi no solicitaste el cambio, ignora este mensaje.`,
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) console.warn("[password-recovery] Resend rechazó el envío", response.status);
  } catch {
    console.warn("[password-recovery] No se pudo preparar o enviar el enlace");
  }
}
