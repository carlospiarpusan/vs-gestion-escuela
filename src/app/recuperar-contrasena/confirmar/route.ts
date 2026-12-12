import { NextResponse } from "next/server";
import { createPasswordRecoveryClient } from "@/lib/password-recovery-server";

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

  if (code && !searchParams.has("error")) {
    try {
      const supabase = await createPasswordRecoveryClient();
      const { data, error } = await supabase.auth.exchangeCodeForSession(code);

      if (!error && data.session) {
        return NextResponse.redirect(new URL("/recuperar-contrasena/nueva", origin), { headers });
      }
    } catch {
      console.warn("[password-recovery] No se pudo verificar el enlace con Supabase");
    }
  }

  return NextResponse.redirect(new URL("/recuperar-contrasena?estado=enlace", origin), { headers });
}
