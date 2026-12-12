import type { SupabaseClient } from "@supabase/supabase-js";
import type { Perfil } from "@/types/database";

export async function getDashboardUserAndProfile(supabase: SupabaseClient) {
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError || !user) return null;

  const { data: perfil, error: perfilError } = await supabase
    .from("perfiles")
    .select(
      "id, escuela_id, sede_id, nombre, email, rol, telefono, avatar_url, activo, ultimo_acceso, created_at"
    )
    .eq("id", user.id)
    .maybeSingle();

  if (perfilError || !perfil?.activo) return null;
  return { user, perfil: perfil as Perfil };
}
