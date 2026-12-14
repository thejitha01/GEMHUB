import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (file) => readFile(new URL(file, root), "utf8");

test("workspace views live on dashboard paths and require authenticated sign-in", async () => {
  const [page, dashboard, shell, script, api] = await Promise.all([
    read("app/page.tsx"),
    read("app/dashboard/page.tsx"),
    read("public/index.html"),
    read("public/channels.js"),
    read("app/api/[...segments]/route.ts"),
  ]);

  assert.match(page, /getFacetMarkup/);
  assert.match(dashboard, /getFacetMarkup\(true\)/);
  assert.match(page, /class="public-market is-hidden"/);
  assert.match(page, /class="dashboard-auth-wall"/);
  assert.match(shell, /id="dashboard-auth-wall"/);
  assert.match(script, /location\.pathname === dashboardPath/);
  assert.match(script, /view !== "public" && !verified\(\)/);
  assert.match(script, /openAuth\(\)/);
  assert.match(script, /params\.set\("view", view\)/);
  assert.doesNotMatch(script, /location\.hash/);
  assert.doesNotMatch(shell, /href="#(public-market|channel-hub|buyer-workspace|seller-workspace|catalog|selected-lot)"/);
  assert.match(api, /path\.join\("\/"\) === "seller\/lots"\)[\s\S]*?getCurrentUser\(request\)/);
  assert.match(api, /path\.join\("\/"\) === "buyer\/workspace"\)[\s\S]*?getCurrentUser\(request\)/);
  assert.match(api, /path\.join\("\/"\) === "channels"\)[\s\S]*?getCurrentUser\(request\)/);
});

test("repeatable demo seed belongs to an active account and covers buyer, seller, and channels", async () => {
  const seed = await read("supabase/seed.sql");

  assert.match(seed, /is_verified = true/);
  assert.match(seed, /auth_user_id is not null/);
  assert.match(seed, /on conflict \(channel_id, user_id\)/);
  assert.match(seed, /on conflict \(lot_id, user_id, idempotency_key\)/);
  assert.match(seed, /Demo · Violet horizon · active/);
  assert.match(seed, /Demo · Royal blue · completed win/);
  assert.match(seed, /Demo · Ceylon sapphire · active/);
  assert.match(seed, /Demo · Blue Hour sapphire/);
  assert.match(seed, /Demo · Viewing this week/);
  assert.match(seed, /on conflict \(event_key\)/);
});
