import { json } from "@/lib/api";

export async function GET() {
  const configured = Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY &&
    process.env.SUPABASE_SERVICE_ROLE_KEY,
  );
  return json({
    status: configured ? "ok" : "needs_supabase_configuration",
    service: "Facet Next.js API",
    supabase_configured: configured,
    server_time: new Date().toISOString(),
  }, configured ? 200 : 503);
}
