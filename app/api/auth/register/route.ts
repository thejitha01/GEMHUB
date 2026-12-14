import { z } from "zod";
import { fail, HttpError, json, readJson } from "@/lib/api";
import { completeAuthenticatedProfile } from "@/lib/auth/complete-authenticated-profile";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { getSupabasePublic } from "@/lib/supabase/public";

const registrationSchema = z.object({
  full_name: z.string().trim().min(3).max(100),
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  password: z.string().min(8).max(72),
  nic_number: z.string().trim().min(10).max(12),
  physical_address: z.string().trim().min(10).max(500),
  phone_number: z.string().regex(/^\+94\d{9}$/),
  business_name: z.string().trim().max(100).optional().default(""),
  ngja_license_number: z.string().trim().max(100).optional().default(""),
});

export async function POST(request: Request) {
  try {
    const parsed = registrationSchema.safeParse(await readJson(request));
    if (!parsed.success) throw new HttpError(422, parsed.error.issues[0]?.message || "Registration details are invalid.");
    const registration = parsed.data;
    const admin = getSupabaseAdmin();

    const [{ data: byEmail, error: emailError }, { data: byNic, error: nicError }, { data: byPhone, error: phoneError }] = await Promise.all([
      admin.from("users").select("id").eq("email", registration.email).maybeSingle(),
      admin.from("users").select("id").eq("nic_number", registration.nic_number).maybeSingle(),
      admin.from("users").select("id").eq("phone_number", registration.phone_number).maybeSingle(),
    ]);
    if (emailError) throw new Error(emailError.message);
    if (byEmail) throw new HttpError(409, "This email address is already registered. Sign in with its password; accounts from the previous email-code flow may need an admin to set a password.");
    if (nicError) throw new Error(nicError.message);
    if (phoneError) throw new Error(phoneError.message);
    if (byNic || byPhone) {
      throw new HttpError(409, "One or more identity details are already registered. Contact support to recover an existing account.");
    }

    const { error: expiredRegistrationsError } = await admin
      .from("pending_registrations")
      .delete()
      .lt("expires_at", new Date().toISOString());
    if (expiredRegistrationsError && expiredRegistrationsError.code !== "42P01") {
      throw new Error(expiredRegistrationsError.message);
    }

    const { error: pendingError } = await admin.from("pending_registrations").upsert({
      email: registration.email,
      full_name: registration.full_name,
      nic_number: registration.nic_number,
      physical_address: registration.physical_address,
      phone_number: registration.phone_number,
      business_name: registration.business_name || null,
      ngja_license_number: registration.ngja_license_number || null,
      updated_at: new Date().toISOString(),
    }, { onConflict: "email" });
    if (pendingError) {
      if (pendingError.code === "42P01") {
        throw new HttpError(503, "The Supabase security migration has not been applied.");
      }
      throw new Error(pendingError.message);
    }

    const { data: signupData, error: signupError } = await getSupabasePublic().auth.signUp({
      email: registration.email,
      password: registration.password,
    });
    if (signupError) throw new HttpError(signupError.status === 429 ? 429 : 400, signupError.message);
    if (!signupData.user || !signupData.session) {
      throw new HttpError(503, "No immediate sign-in session was created. Check that Confirm email is off in Supabase Authentication. If this email already has an account from the previous email-code flow, ask an admin to set a password.");
    }

    const { data: authData, error: authError } = await admin.auth.getUser(signupData.session.access_token);
    if (authError || !authData.user) throw new HttpError(401, "Your new sign-in session could not be validated.");
    const { profile, accountEmail } = await completeAuthenticatedProfile(authData.user, registration.email);

    return json({
      message: "Your account was created and you are signed in.",
      user_id: profile.id,
      email: accountEmail,
      full_name: profile.full_name,
      phone_number: profile.phone_number,
      is_verified: profile.is_verified,
      licensed_dealer_badge: Boolean(profile.ngja_license_number),
      access_token: signupData.session.access_token,
      refresh_token: signupData.session.refresh_token,
      token_type: "bearer",
    }, 201);
  } catch (error) {
    return fail(error);
  }
}
