import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase/admin";

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export type UserProfile = {
  id: number;
  auth_user_id: string;
  email: string;
  full_name: string;
  nic_number: string;
  physical_address: string;
  phone_number: string;
  business_name: string | null;
  ngja_license_number: string | null;
  is_verified: boolean;
  completed_transactions: number;
};

export function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status });
}

export function fail(error: unknown) {
  if (error instanceof HttpError) {
    return json({ detail: error.message }, error.status);
  }
  if (error instanceof Error && error.message.startsWith("Supabase is not configured.")) {
    return json({ detail: "Supabase is not configured. Add the project keys to .env.local and restart Next.js." }, 503);
  }
  console.error("API request failed:", error);
  return json({ detail: "The server could not complete the request." }, 500);
}

export async function readJson(request: Request) {
  try {
    return await request.json();
  } catch {
    throw new HttpError(400, "Request body must be valid JSON.");
  }
}

export function unwrap<T>(result: { data: T | null; error: { message: string } | null }): T {
  if (result.error) {
    throw new Error(result.error.message);
  }
  if (result.data === null) {
    throw new Error("The database returned no result.");
  }
  return result.data;
}

export async function getCurrentUser(request: Request): Promise<UserProfile> {
  const authorization = request.headers.get("authorization");
  if (!authorization?.startsWith("Bearer ")) {
    throw new HttpError(401, "A verified account token is required.");
  }

  const token = authorization.slice("Bearer ".length).trim();
  if (!token) {
    throw new HttpError(401, "A verified account token is required.");
  }

  const admin = getSupabaseAdmin();
  const { data: authData, error: authError } = await admin.auth.getUser(token);
  if (authError || !authData.user) {
    throw new HttpError(401, "Your session is invalid. Verify your email again.");
  }

  const { data: profile, error: profileError } = await admin
    .from("users")
    .select("*")
    .eq("auth_user_id", authData.user.id)
    .maybeSingle();

  if (profileError) throw new Error(profileError.message);
  if (!profile || !profile.is_verified) {
    throw new HttpError(401, "A verified account is required.");
  }
  return profile as UserProfile;
}

export async function requireChannelMember(channelId: number, userId: number) {
  const admin = getSupabaseAdmin();
  const { data: channel, error: channelError } = await admin
    .from("private_channels")
    .select("*")
    .eq("id", channelId)
    .maybeSingle();
  if (channelError) throw new Error(channelError.message);

  const { data: membership, error: membershipError } = await admin
    .from("channel_members")
    .select("*")
    .eq("channel_id", channelId)
    .eq("user_id", userId)
    .eq("status", "approved")
    .maybeSingle();
  if (membershipError) throw new Error(membershipError.message);
  if (!channel || !membership) {
    throw new HttpError(404, "This private channel was not found or you are not a member.");
  }
  return { channel, membership };
}

export async function createEvent(topic: string, eventType: string, payload: object) {
  const { error } = await getSupabaseAdmin().from("realtime_events").insert({
    topic,
    event_type: eventType,
    payload_json: payload,
  });
  if (error) throw new Error(error.message);
}

export async function createNotification(
  userId: number,
  role: string,
  kind: string,
  title: string,
  message: string,
  data: object,
  eventKey: string,
) {
  const admin = getSupabaseAdmin();
  const { data: inserted, error } = await admin.from("notifications").upsert(
    {
      user_id: userId,
      role,
      kind,
      title,
      message,
      data_json: JSON.stringify(data),
      event_key: eventKey,
    },
    { onConflict: "event_key", ignoreDuplicates: true },
  ).select("id,role,kind,title,message").maybeSingle();
  if (error) throw new Error(error.message);

  if (inserted) {
    await createEvent(`user:${userId}`, "notification", { ...inserted, data });
  }
}

export function asIso(value: string | null | undefined) {
  return value ? new Date(value).toISOString() : null;
}
