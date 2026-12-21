import { Pool } from "pg";

declare global {
  var __autoescuelaServerDbPool: Pool | undefined;
}

export function getServerDbPool() {
  const databaseUrl = process.env.DATABASE_URL;

  if (!databaseUrl) {
    throw new Error("DATABASE_URL no está configurada.");
  }

  if (!global.__autoescuelaServerDbPool) {
    const { hostname, port } = (() => {
      try {
        const parsed = new URL(databaseUrl);
        return { hostname: parsed.hostname, port: parsed.port };
      } catch {
        return { hostname: "", port: "" };
      }
    })();

    const isSupabasePooler = hostname.includes("pooler.supabase.com");
    // Puerto 6543 = modo transacción de Supavisor: las conexiones del pooler se comparten entre
    // instancias, por lo que cada instancia puede abrir algunas más sin agotar el servidor.
    const isTransactionPooler = isSupabasePooler && port === "6543";

    global.__autoescuelaServerDbPool = new Pool({
      connectionString: databaseUrl,
      // Las pantallas financieras lanzan ~10 queries en paralelo.
      // 6 mantiene el costo bajo sin generar colas excesivas.
      max: isTransactionPooler ? 10 : isSupabasePooler ? 6 : 8,
      // Reutilizar conexiones al navegar entre modulos evita repetir el handshake.
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 15_000,
      // Reciclar conexiones de vez en cuando sin repetir el handshake TLS cada pocas consultas
      // (un informe ya ejecuta ~20 consultas por carga).
      maxUses: 7_500,
      allowExitOnIdle: true,
    });
  }

  return global.__autoescuelaServerDbPool;
}
