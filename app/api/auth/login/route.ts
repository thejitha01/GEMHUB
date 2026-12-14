import { z } from "zod";
import { fail, HttpError, json, readJson } from "@/lib/api";
import { completeAuthenticatedProfile } from "@/lib/auth/complete-authenticated-profile";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { getSupabasePublic } from "@/lib/supabase/public";

const loginSchema = z.object({
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  password: z.string().min(1).max(72),
});

export async function POST(request: Request) {
  try {
    const parsed = loginSchema.safeParse(await readJson(request));
    if (!parsed.success) throw new HttpError(422, "Enter a valid email address and password.");

    const { data: sessionData, error: loginError } = await getSupabasePublic().auth.signInWithPassword(parsed.data);
    if (loginError || !sessionData.user || !sessionData.session) {
      if (loginError?.status === 429) throw new HttpError(429, "Too many sign-in attempts. Wait a while before trying again.");
      throw new HttpError(401, "Email or password is incorrect.");
    }

    const { data: authData, error: authError } = await getSupabaseAdmin().auth.getUser(sessionData.session.access_token);
    if (authError || !authData.user) throw new HttpError(401, "Your sign-in session could not be validated.");

    const { profile, accountEmail } = await completeAuthenticatedProfile(authData.user, parsed.data.email);
    return json({
      message: "Signed in.",
      user_id: profile.id,
      email: accountEmail,
      full_name: profile.full_name,
      phone_number: profile.phone_number,
      is_verified: profile.is_verified,
      licensed_dealer_badge: Boolean(profile.ngja_license_number),
      access_token: sessionData.session.access_token,
      refresh_token: sessionData.session.refresh_token,
      token_type: "bearer",
    });
  } catch (error) {
    return fail(error);
  }
}
