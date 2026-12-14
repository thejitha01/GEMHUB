import { z } from "zod";
import { fail, HttpError, json, readJson } from "@/lib/api";
import { getSupabasePublic } from "@/lib/supabase/public";

const refreshSchema = z.object({ refresh_token: z.string().min(20) });

export async function POST(request: Request) {
  try {
    const parsed = refreshSchema.safeParse(await readJson(request));
    if (!parsed.success) throw new HttpError(401, "Your session has expired. Sign in again.");
    const { data, error } = await getSupabasePublic().auth.refreshSession({ refresh_token: parsed.data.refresh_token });
    if (error || !data.session) throw new HttpError(401, "Your session has expired. Sign in again.");
    return json({
      access_token: data.session.access_token,
      refresh_token: data.session.refresh_token,
      token_type: "bearer",
    });
  } catch (error) {
    return fail(error);
  }
}
