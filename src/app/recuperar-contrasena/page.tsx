import { RequestRecoveryForm } from "./recovery-forms";

export default async function PasswordRecoveryPage({
  searchParams,
}: {
  searchParams: Promise<{ estado?: string }>;
}) {
  const { estado } = await searchParams;

  return (
    <>
      <h1 className="mb-4 text-2xl font-semibold tracking-tight">Recuperar contraseña</h1>
      <RequestRecoveryForm invalidLink={estado === "enlace"} />
    </>
  );
}
