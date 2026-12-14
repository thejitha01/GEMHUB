import type { User } from "@supabase/supabase-js";
import { HttpError } from "@/lib/api";
import { getSupabaseAdmin } from "@/lib/supabase/admin";

type VerifiedProfile = {
  id: number;
  email: string;
  full_name: string;
  phone_number: string;
  is_verified: boolean;
  ngja_license_number: string | null;
};

export async function completeAuthenticatedProfile(authUser: User, expectedEmail?: string) {
  if (!authUser.email_confirmed_at) {
    throw new HttpError(401, "This account is not enabled for sign-in. Contact support.");
  }
  const accountEmail = authUser.email?.trim().toLowerCase();
  if (!accountEmail || (expectedEmail && accountEmail !== expectedEmail)) {
    throw new HttpError(401, "The signed-in account does not match this email address.");
  }

  const admin = getSupabaseAdmin();
  const { data: linkedProfile, error: linkedError } = await admin
    .from("users")
    .select("id,email,full_name,phone_number,is_verified,ngja_license_number")
    .eq("auth_user_id", authUser.id)
    .maybeSingle();
  if (linkedError) throw new Error(linkedError.message);

  let profile = linkedProfile as VerifiedProfile | null;
  if (!profile) {
    const { data: created, error: registrationError } = await admin.rpc("complete_email_registration", {
      p_auth_user_id: authUser.id,
      p_email: accountEmail,
    });
    if (registrationError) {
      if (registrationError.code === "P0002") {
        throw new HttpError(404, "No registration profile was found for this email. Create an account before signing in.");
      }
      if (registrationError.code === "23505" || registrationError.code === "P0001") {
        throw new HttpError(409, registrationError.message);
      }
      throw new Error(registrationError.message);
    }
    profile = created as VerifiedProfile | null;
  }
  if (!profile) throw new Error("Email registration completed without returning a profile.");

  return { profile, accountEmail };
}
