import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSiteUrl } from "@/lib/site-metadata";
import { RequestRecoveryForm } from "./recovery-forms";

export default async function PasswordRecoveryPage({
  searchParams,
}: {
  searchParams: Promise<{ estado?: string }>;
}) {
  const { estado } = await searchParams;

  if (process.env.VERCEL_ENV === "production") {
    const site = getSiteUrl();
    const host = (await headers()).get("host");
    if (host && host !== site.host) {
      const canonical = new URL("/recuperar-contrasena", site);
      if (estado === "enlace") canonical.searchParams.set("estado", estado);
      redirect(canonical.href);
    }
  }

  return (
    <>
      <h1 className="mb-4 text-2xl font-semibold tracking-tight">Recuperar contraseña</h1>
      <RequestRecoveryForm invalidLink={estado === "enlace"} />
    </>
  );
}
