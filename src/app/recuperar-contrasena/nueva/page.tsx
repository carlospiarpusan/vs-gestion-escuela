import { redirect } from "next/navigation";
import { createPasswordRecoveryClient } from "@/lib/password-recovery-server";
import { SetPasswordForm } from "../recovery-forms";

export default async function NewPasswordPage() {
  const supabase = await createPasswordRecoveryClient(false);
  const { data, error } = await supabase.auth.getUser();

  if (error || !data.user) redirect("/recuperar-contrasena?estado=enlace");

  return (
    <>
      <h1 className="mb-4 text-2xl font-semibold tracking-tight">Nueva contraseña</h1>
      <SetPasswordForm account={data.user.id} />
    </>
  );
}
