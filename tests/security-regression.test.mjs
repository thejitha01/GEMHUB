import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (file) => readFile(new URL(file, root), "utf8");

test("password registration persists validated data outside mutable auth metadata", async () => {
  const [registrationRoute, loginRoute, completionHelper, migration] = await Promise.all([
    read("app/api/auth/register/route.ts"),
    read("app/api/auth/login/route.ts"),
    read("lib/auth/complete-authenticated-profile.ts"),
    read("supabase/migrations/20261213000002_secure_email_registration.sql"),
  ]);

  assert.match(registrationRoute, /from\("pending_registrations"\)\.upsert/);
  assert.doesNotMatch(registrationRoute, /data:\s*\{/);
  assert.match(registrationRoute, /password: z\.string\(\)\.min\(8\)\.max\(72\)/);
  assert.match(registrationRoute, /auth\.signUp/);
  assert.match(registrationRoute, /completeAuthenticatedProfile/);
  assert.match(registrationRoute, /Confirm email is off in Supabase Authentication/);
  assert.match(loginRoute, /auth\.signInWithPassword/);
  assert.match(loginRoute, /completeAuthenticatedProfile/);
  assert.match(completionHelper, /complete_email_registration/);
  assert.match(migration, /auth_verified_at is null/);
  assert.match(migration, /expires_at > now\(\)/);
  assert.match(migration, /grant execute on function public\.complete_email_registration\(uuid, text\) to service_role/);
  assert.match(migration, /revoke all on function public\.complete_email_registration\(uuid, text\) from public, anon, authenticated/);
});

test("pending registrations cannot be accessed directly and reject existing profile claims", async () => {
  const migration = await read("supabase/migrations/20261213000002_secure_email_registration.sql");

  assert.match(migration, /alter table public\.pending_registrations enable row level security/);
  assert.match(migration, /revoke all on table public\.pending_registrations from public, anon, authenticated/);
  assert.match(migration, /where nic_number = pending\.nic_number/);
  assert.match(migration, /where phone_number = pending\.phone_number/);
});

test("password authentication has no OTP or email callback flow", async () => {
  const [html, script, registerRoute, loginRoute, layout] = await Promise.all([
    read("public/index.html"),
    read("public/channels.js"),
    read("app/api/auth/register/route.ts"),
    read("app/api/auth/login/route.ts"),
    read("app/layout.tsx"),
  ]);

  assert.match(html, /name="password" type="password" autocomplete="current-password"/);
  assert.match(html, /name="password" type="password" autocomplete="new-password"/);
  assert.doesNotMatch(html, /otp_code|Verification code|Send a new code/);
  assert.match(script, /request\("\/api\/auth\/login"/);
  assert.match(script, /request\("\/api\/auth\/register"/);
  assert.doesNotMatch(script, /api\/auth\/otp|api\/auth\/verify|setVerifyMode/);
  assert.doesNotMatch(registerRoute, /signInWithOtp|emailRedirectTo/);
  assert.doesNotMatch(loginRoute, /signInWithOtp|verifyOtp/);
  assert.doesNotMatch(layout, /auth\/callback/);
  await Promise.all([
    assert.rejects(read("app/api/auth/otp/route.ts"), { code: "ENOENT" }),
    assert.rejects(read("app/api/auth/verify/route.ts"), { code: "ENOENT" }),
    assert.rejects(read("app/api/auth/complete/route.ts"), { code: "ENOENT" }),
    assert.rejects(read("app/auth/callback/page.tsx"), { code: "ENOENT" }),
  ]);
});

test("channel lot creation and sealed bid events enforce their access boundaries", async () => {
  const [api, migration] = await Promise.all([
    read("app/api/[...segments]/route.ts"),
    read("supabase/migrations/20261213000001_security_and_bid_idempotency.sql"),
  ]);

  assert.match(api, /channel\.created_by_id !== user\.id && !membership\.is_admin/);
  assert.match(api, /\.\.\.\(body\.mode === "open" \? \{ bid_id: result\.bid_id, bidder_id: user\.id \} : \{\}\)/);
  assert.match(migration, /unique \(lot_id, user_id, idempotency_key\)/);
  assert.match(migration, /where lot_id = p_lot_id and user_id = p_user_id and idempotency_key = p_idempotency_key/);
});

test("public lot responses do not disclose the seller's reserve price", async () => {
  const api = await read("app/api/[...segments]/route.ts");
  const publicLotSerializer = api.slice(api.indexOf("async function publicLot"), api.indexOf("async function notifyWatchersAndBidders"));
  const sellerLotsHandler = api.slice(api.indexOf('if (method === "GET" && path.join("/") === "seller/lots")'), api.indexOf('if (method === "GET" && path.join("/") === "buyer/workspace")'));

  assert.doesNotMatch(publicLotSerializer, /reserve_price/);
  assert.match(sellerLotsHandler, /reserve_price: source\.reserve_price/);
  assert.match(sellerLotsHandler, /return json\(\{ lots: result, server_time: new Date\(\)\.toISOString\(\) \}\)/);
});
