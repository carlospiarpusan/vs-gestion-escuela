"use client";

import { useActionState } from "react";
import Link from "next/link";
import { PASSWORD_MIN_LENGTH, PASSWORD_POLICY_HINT } from "@/lib/password-policy";
import { confirmPasswordRecovery, requestPasswordReset, updateRecoveredPassword } from "./actions";

const buttonClass =
  "apple-button-primary min-h-11 w-full justify-center text-sm font-semibold disabled:opacity-50";
const errorClass = "text-sm text-red-700 dark:text-red-300";

export function ConfirmRecoveryForm() {
  const [, action, pending] = useActionState(async () => {
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const form = new FormData();
    form.set("token_hash", fragment.get("token_hash") ?? "");
    form.set("proof", fragment.get("proof") ?? "");
    const { confirmed } = await confirmPasswordRecovery(form);
    window.location.replace(
      confirmed ? "/recuperar-contrasena/nueva" : "/recuperar-contrasena?estado=enlace"
    );
  }, undefined);

  return (
    <form action={action}>
      <button type="submit" className={buttonClass} disabled={pending}>
        {pending ? "Verificando enlace…" : "Continuar para cambiar contraseña"}
      </button>
    </form>
  );
}

export function RequestRecoveryForm({ invalidLink }: { invalidLink: boolean }) {
  const [state, action, pending] = useActionState(requestPasswordReset, {});
  const error =
    state.error || (invalidLink && "El enlace venció o se abrió en otro navegador. Solicita otro.");

  return state.sent ? (
    <p role="status" className="text-sm leading-6 text-slate-700 dark:text-zinc-300">
      Si tu correo está asociado a una cuenta, recibirás un enlace. Revisa también el correo no
      deseado y abre el enlace en este mismo navegador.
    </p>
  ) : (
    <form action={action} className="space-y-3">
      {error && (
        <p role="alert" className={errorClass}>
          {error}
        </p>
      )}
      <div>
        <label htmlFor="recovery-email" className="apple-label">
          Correo de tu cuenta
        </label>
        <input
          id="recovery-email"
          name="email"
          type="email"
          className="apple-input"
          autoComplete="email"
          maxLength={254}
          required
        />
      </div>
      <button type="submit" className={buttonClass} disabled={pending}>
        {pending ? "Solicitando…" : "Enviar enlace"}
      </button>
    </form>
  );
}

export function SetPasswordForm({ account }: { account: string }) {
  const [state, action, pending] = useActionState(updateRecoveredPassword, {});

  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="account" value={account} />
      <div>
        <label htmlFor="new-password" className="apple-label">
          Nueva contraseña
        </label>
        <input
          id="new-password"
          className="apple-input"
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={PASSWORD_MIN_LENGTH}
          aria-describedby="password-help"
          required
        />
        <p id="password-help" className="mt-1 text-xs leading-5 text-slate-600 dark:text-zinc-400">
          {PASSWORD_POLICY_HINT}
        </p>
      </div>
      <div>
        <label htmlFor="confirm-password" className="apple-label">
          Confirmar contraseña
        </label>
        <input
          id="confirm-password"
          className="apple-input"
          name="confirmation"
          type="password"
          autoComplete="new-password"
          minLength={PASSWORD_MIN_LENGTH}
          required
        />
      </div>
      {state.error && (
        <p role="alert" className={errorClass}>
          {state.error}
        </p>
      )}
      <button type="submit" className={buttonClass} disabled={pending}>
        {pending ? "Guardando…" : "Guardar contraseña"}
      </button>
      <Link
        href="/recuperar-contrasena"
        className="apple-link inline-flex min-h-11 items-center text-sm"
      >
        Solicitar otro enlace
      </Link>
    </form>
  );
}
