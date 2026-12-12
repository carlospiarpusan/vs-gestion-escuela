import "server-only";

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

const RECOVERY_PATH = "/recuperar-contrasena";
const RECOVERY_COOKIE = "condusoft-password-recovery";
const REQUEST_COOKIE = "condusoft-password-recovery-request";
const RECOVERY_COOKIE_MAX_AGE = 60 * 60;

export async function startPasswordRecoveryRequest() {
  const secret = randomBytes(32).toString("hex");
  const cookieStore = await cookies();
  cookieStore.set(REQUEST_COOKIE, secret, {
    path: RECOVERY_PATH,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: RECOVERY_COOKIE_MAX_AGE,
  });
  return secret;
}

export function signPasswordRecoveryLink(tokenHash: string, secret: string) {
  return createHmac("sha256", secret).update(tokenHash).digest("hex");
}

export async function verifyPasswordRecoveryLink(tokenHash: string, proof: string) {
  const secret = (await cookies()).get(REQUEST_COOKIE)?.value;
  if (!secret || !/^[a-f0-9]{64}$/.test(proof)) return false;

  const expected = signPasswordRecoveryLink(tokenHash, secret);
  return timingSafeEqual(Buffer.from(proof, "hex"), Buffer.from(expected, "hex"));
}

export async function createPasswordRecoveryClient(writable = true) {
  const cookieStore = await cookies();

  // La sesión de recuperación solo existe en estas rutas y usa cookies distintas al acceso normal.
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookieOptions: {
        name: RECOVERY_COOKIE,
        path: RECOVERY_PATH,
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
      },
      cookies: {
        getAll: () => cookieStore.getAll(),
        setAll: (values) => {
          if (!writable) return;
          for (const { name, value, options } of values) {
            cookieStore.set(name, value, {
              ...options,
              maxAge: options.maxAge === 0 ? 0 : RECOVERY_COOKIE_MAX_AGE,
            });
          }
        },
      },
    }
  );
}

export async function clearPasswordRecoverySession() {
  const cookieStore = await cookies();
  for (const { name } of cookieStore.getAll()) {
    if (name === RECOVERY_COOKIE || name.startsWith(`${RECOVERY_COOKIE}.`)) {
      cookieStore.set(name, "", { path: RECOVERY_PATH, maxAge: 0 });
    }
  }
}
