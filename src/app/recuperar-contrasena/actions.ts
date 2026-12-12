"use server";

import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { after } from "next/server";
import { z } from "zod";
import { getPasswordValidationError } from "@/lib/password-policy";
import {
  getPasswordRecoveryEmailConfig,
  sendPasswordRecoveryEmail,
} from "@/lib/password-recovery-email";
import {
  clearPasswordRecoverySession,
  createPasswordRecoveryClient,
  startPasswordRecoveryRequest,
  verifyPasswordRecoveryLink,
} from "@/lib/password-recovery-server";
import { getSiteUrl } from "@/lib/site-metadata";

type FormState = { error?: string; sent?: boolean };

const emailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));
const requestError = "No se pudo solicitar el enlace. Intenta de nuevo en unos minutos.";
const expiredError = "La sesión de recuperación venció. Solicita otro enlace.";

export async function requestPasswordReset(_: FormState, form: FormData): Promise<FormState> {
  const email = emailSchema.safeParse(form.get("email"));
  if (!email.success) return { error: "Escribe un correo válido." };

  try {
    const emailConfig = getPasswordRecoveryEmailConfig();
    if (emailConfig) {
      const request = new Request(getSiteUrl(), { headers: await headers() });
      const secret = await startPasswordRecoveryRequest();
      after(() => sendPasswordRecoveryEmail(email.data, request, secret, emailConfig));
      return { sent: true };
    }

    const supabase = await createPasswordRecoveryClient();
    const redirectTo = new URL("/recuperar-contrasena/confirmar", getSiteUrl()).href;
    const { error } = await supabase.auth.resetPasswordForEmail(email.data, { redirectTo });

    // Los límites de envío por buzón no deben revelar si la cuenta existe.
    if (!error || error.code === "over_email_send_rate_limit") return { sent: true };
    console.warn("[password-recovery] Solicitud rechazada por Supabase", error.code, error.status);
    if (error.code === "email_address_not_authorized") return { sent: true };
  } catch {
    return { error: requestError };
  }

  return { error: requestError };
}

export async function confirmPasswordRecovery(form: FormData) {
  const tokenHash = form.get("token_hash");
  const proof = form.get("proof");

  if (typeof tokenHash === "string" && tokenHash.length <= 256 && typeof proof === "string") {
    try {
      if (await verifyPasswordRecoveryLink(tokenHash, proof)) {
        const supabase = await createPasswordRecoveryClient();
        const { data, error } = await supabase.auth.verifyOtp({
          token_hash: tokenHash,
          type: "recovery",
        });
        if (!error && data.session) return { confirmed: true };
      }
    } catch {
      console.warn("[password-recovery] No se pudo confirmar el enlace enviado por correo");
    }
  }

  return { confirmed: false };
}

export async function updateRecoveredPassword(_: FormState, form: FormData): Promise<FormState> {
  const password = form.get("password");
  if (typeof password !== "string") return { error: "Escribe una nueva contraseña." };

  const passwordError = getPasswordValidationError(password);
  if (passwordError) return { error: passwordError };
  if (password !== form.get("confirmation")) return { error: "Las contraseñas no coinciden." };

  const saveError = "No se pudo guardar la contraseña. Intenta de nuevo.";
  try {
    const supabase = await createPasswordRecoveryClient();
    const { data, error: sessionError } = await supabase.auth.getUser();
    if (sessionError || !data.user || data.user.id !== form.get("account")) {
      return { error: expiredError };
    }

    const { error } = await supabase.auth.updateUser({
      password,
      data: { debe_cambiar_password: false },
    });
    if (error?.code === "same_password") {
      return { error: "Elige una contraseña diferente a la anterior." };
    }
    if (error) return { error: saveError };

    const logout = await supabase.auth.signOut({ scope: "local" }).catch(() => null);
    if (!logout || logout.error) await clearPasswordRecoverySession();
  } catch {
    return { error: saveError };
  }

  redirect("/login?password=updated");
}
