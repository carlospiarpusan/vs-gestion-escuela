import type { Metadata } from "next";
import Link from "next/link";
import CondusoftLogo from "@/components/brand/CondusoftLogo";

export const metadata: Metadata = {
  title: "Recuperar contraseña",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function PasswordRecoveryLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-[#fbfbfd] px-4 py-6 text-[#111111] dark:bg-zinc-950 dark:text-white">
      <section className="w-full max-w-[430px] rounded-[28px] border border-black/10 bg-white px-5 py-6 sm:px-7 dark:border-white/10 dark:bg-zinc-900">
        <Link href="/" className="mb-5 inline-flex min-h-11 items-center hover:opacity-80">
          <CondusoftLogo size="md" />
        </Link>
        {children}
        <Link
          href="/login"
          className="apple-link mt-2 inline-flex min-h-11 items-center text-sm font-semibold"
        >
          Volver a iniciar sesión
        </Link>
      </section>
    </main>
  );
}
