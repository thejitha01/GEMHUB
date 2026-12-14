import { z } from "zod";
import {
  asIso,
  createEvent,
  createNotification,
  fail,
  getCurrentUser,
  HttpError,
  json,
  readJson,
  requireChannelMember,
  type UserProfile,
} from "@/lib/api";
import { getSupabaseAdmin } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const bidSchema = z.object({
  amount: z.number().finite().positive(),
  mode: z.enum(["open", "sealed"]).default("open"),
  idempotency_key: z.string().min(16).max(80),
});

const publicLotSchema = z.object({
  name: z.string().trim().min(2).max(120),
  category: z.string().trim().min(2).max(40),
  carat_weight: z.number().positive().max(10000),
  origin: z.string().trim().min(2).max(120),
  treatment: z.string().trim().min(2).max(120),
  certificate_lab: z.string().trim().max(60).nullable().optional(),
  certificate_number: z.string().trim().max(100).nullable().optional(),
  image_url: z.string().url().max(500).nullable().optional(),
  starting_bid: z.number().positive(),
  reserve_price: z.number().positive().nullable().optional(),
  ends_at: z.string().datetime(),
  anti_sniping_seconds: z.number().int().min(30).max(600).default(120),
  quick_increments: z.array(z.number().positive()).min(1).max(5).default([50, 100, 250]),
});

const channelLotSchema = z.object({
  name: z.string().trim().min(2).max(120),
  carat_weight: z.number().positive().max(10000),
  origin: z.string().trim().min(2).max(120),
  treatment: z.string().trim().min(2).max(120),
  certificate_lab: z.string().trim().min(2).max(60),
  certificate_number: z.string().trim().min(2).max(100),
  image_url: z.string().url().max(500).nullable().optional(),
  starting_bid: z.number().positive(),
  ends_at: z.string().datetime(),
  anti_sniping_seconds: z.number().int().min(30).max(600).default(120),
  quick_increments: z.array(z.number().positive()).min(1).max(5).default([50, 100, 250]),
});

function assert<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new HttpError(422, parsed.error.issues[0]?.message || "The request data is invalid.");
  }
  return parsed.data;
}

function numericId(value: string | undefined, label = "ID") {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(422, `A valid ${label} is required.`);
  return id;
}

function decodedJson(value: string | null | undefined, fallback: unknown) {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function formatPublicLot(
  lot: Record<string, any>,
  bids: Record<string, any>[],
  bidCount: number | null,
  extensionCount: number | null,
  bidderNames: Map<number, string>,
) {
  const endsAt = new Date(lot.ends_at);
  const remaining = endsAt.getTime() - Date.now();

  return {
    id: lot.id,
    name: lot.name,
    category: lot.category,
    carat_weight: lot.carat_weight,
    origin: lot.origin,
    treatment: lot.treatment,
    certificate_lab: lot.certificate_lab,
    certificate_number: lot.certificate_number,
    is_certified: Boolean(lot.certificate_lab && lot.certificate_number),
    image_url: lot.image_url,
    starting_bid: lot.starting_bid,
    current_bid: lot.current_bid,
    quick_increments: decodedJson(lot.quick_increments, [50, 100, 250]),
    ends_at: endsAt.toISOString(),
    anti_sniping_seconds: lot.anti_sniping_seconds,
    anti_sniping_active: remaining >= 0 && remaining <= lot.anti_sniping_seconds * 1000,
    extension_count: extensionCount || 0,
    open_bid_count: bidCount || 0,
    open_history: bids.map((bid) => ({
      id: bid.id,
      bidder: bidderNames.get(bid.user_id) || "Member",
      amount: bid.amount,
      created_at: asIso(bid.created_at),
    })),
  };
}

async function publicLot(lot: Record<string, any>) {
  const admin = getSupabaseAdmin();
  const [{ data: bids, count: bidCount, error: bidsError }, { count: extensionCount, error: extensionError }] = await Promise.all([
    admin.from("public_bids").select("id,user_id,amount,created_at", { count: "exact" }).eq("lot_id", lot.id).order("created_at", { ascending: false }).order("id", { ascending: false }).limit(12),
    admin.from("bid_extension_audits").select("id", { count: "exact", head: true }).eq("lot_scope", "public").eq("lot_id", lot.id),
  ]);
  if (bidsError) throw new Error(bidsError.message);
  if (extensionError) throw new Error(extensionError.message);

  const bidderIds = [...new Set((bids || []).map((bid) => bid.user_id))];
  const { data: bidders, error: biddersError } = bidderIds.length
    ? await admin.from("users").select("id,full_name,business_name").in("id", bidderIds)
    : { data: [], error: null };
  if (biddersError) throw new Error(biddersError.message);
  const bidderNames = new Map<number, string>((bidders || []).map((user) => [
    user.id,
    user.business_name || user.full_name || "Member",
  ]));
  return formatPublicLot(lot, bids || [], bidCount, extensionCount, bidderNames);
}

async function serializePublicLots(lots: Record<string, any>[]) {
  if (!lots.length) return [];
  const admin = getSupabaseAdmin();
  const lotData = await Promise.all(lots.map(async (lot) => {
    const [{ data: bids, count: bidCount, error: bidsError }, { count: extensionCount, error: extensionError }] = await Promise.all([
      admin.from("public_bids").select("id,user_id,amount,created_at", { count: "exact" }).eq("lot_id", lot.id).order("created_at", { ascending: false }).order("id", { ascending: false }).limit(12),
      admin.from("bid_extension_audits").select("id", { count: "exact", head: true }).eq("lot_scope", "public").eq("lot_id", lot.id),
    ]);
    if (bidsError) throw new Error(bidsError.message);
    if (extensionError) throw new Error(extensionError.message);
    return { lot, bids: bids || [], bidCount, extensionCount };
  }));
  const bidderIds = [...new Set(lotData.flatMap(({ bids }) => bids.map((bid) => bid.user_id)))];
  const { data: bidders, error: biddersError } = bidderIds.length
    ? await admin.from("users").select("id,full_name,business_name").in("id", bidderIds)
    : { data: [], error: null };
  if (biddersError) throw new Error(biddersError.message);
  const bidderNames = new Map<number, string>((bidders || []).map((user) => [
    user.id,
    user.business_name || user.full_name || "Member",
  ]));
  return lotData.map(({ lot, bids, bidCount, extensionCount }) =>
    formatPublicLot(lot, bids, bidCount, extensionCount, bidderNames));
}

async function notifyWatchersAndBidders(
  lot: Record<string, any>,
  scope: "public" | "channel",
  kind: string,
  title: string,
  body: string,
  suffix: string,
) {
  const admin = getSupabaseAdmin();
  const table = scope === "public" ? "public_bids" : "bids";
  const [{ data: bids, error: bidsError }, { data: watchers, error: watchersError }] = await Promise.all([
    admin.from(table).select("user_id").eq("lot_id", lot.id),
    scope === "public"
      ? admin.from("watchlist_entries").select("user_id").eq("lot_id", lot.id)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (bidsError) throw new Error(bidsError.message);
  if (watchersError) throw new Error(watchersError.message);
  const recipients = new Set<number>([
    ...(bids || []).map((row) => row.user_id),
    ...(watchers || []).map((row) => row.user_id),
  ]);
  if (lot.created_by_id) recipients.add(lot.created_by_id);
  let channelOwnerId: number | null = null;
  if (scope === "channel") {
    const { data: channel, error } = await admin.from("private_channels").select("created_by_id").eq("id", lot.channel_id).maybeSingle();
    if (error) throw new Error(error.message);
    channelOwnerId = channel?.created_by_id ?? null;
    if (channelOwnerId) recipients.add(channelOwnerId);
  }
  for (const userId of recipients) {
    const role = scope === "channel" && userId === channelOwnerId
      ? "channel_owner"
      : userId === lot.created_by_id ? "seller" : "buyer";
    await createNotification(userId, role, kind, title, body, {
      lot_id: lot.id,
      lot_name: lot.name,
      scope,
      channel_id: scope === "channel" ? lot.channel_id : null,
      current_bid: lot.current_bid,
      ends_at: asIso(lot.ends_at),
    }, `${scope}:${lot.id}:${suffix}:${userId}`);
  }
}

async function processTimeNotifications() {
  const admin = getSupabaseAdmin();
  const now = new Date();
  const [{ data: publicLots, error: publicError }, { data: channelLots, error: channelError }] = await Promise.all([
    admin.from("public_gem_lots").select("*"),
    admin.from("gem_lots").select("*"),
  ]);
  if (publicError) throw new Error(publicError.message);
  if (channelError) throw new Error(channelError.message);

  for (const [scope, lots] of [["public", publicLots || []], ["channel", channelLots || []]] as const) {
    for (const lot of lots) {
      const secondsLeft = (new Date(lot.ends_at).getTime() - now.getTime()) / 1000;
      if (secondsLeft > 0 && secondsLeft <= 600) {
        await notifyWatchersAndBidders(lot, scope, "closing_10m", "Auction closing soon", `${lot.name} closes in under 10 minutes.`, "closing-10m");
      }
      if (secondsLeft > 0 && secondsLeft <= 60) {
        await notifyWatchersAndBidders(lot, scope, "closing_1m", "Final minute", `${lot.name} closes in under one minute.`, "closing-1m");
      }
      if (secondsLeft > 0) continue;

      const bidTable = scope === "public" ? "public_bids" : "bids";
      let bidsQuery = admin.from(bidTable).select("*").eq("lot_id", lot.id).order("amount", { ascending: false }).order("id", { ascending: true });
      if (scope === "channel") bidsQuery = bidsQuery.eq("mode", "open");
      const { data: bids, error: bidError } = await bidsQuery.limit(1);
      if (bidError) throw new Error(bidError.message);
      const winner = bids?.[0];
      const reserveMet = !lot.reserve_price || (winner && winner.amount >= lot.reserve_price);
      const outcome = winner && reserveMet ? "sold" : "unsold";
      const payload = {
        lot_id: lot.id,
        lot_name: lot.name,
        scope,
        winning_bid: winner?.amount ?? null,
      };
      if (winner && reserveMet) {
        await createNotification(
          winner.user_id,
          "buyer",
          "won_lot",
          "You won a gem lot",
          `You won ${lot.name}. Payment is due within 24 hours.`,
          { ...payload, payment_deadline: new Date(now.getTime() + 86400000).toISOString() },
          `${scope}:${lot.id}:won:${winner.user_id}`,
        );
      }
      if (lot.created_by_id) {
        await createNotification(lot.created_by_id, "seller", outcome, "Auction closed", `${lot.name} closed ${outcome}.`, payload, `${scope}:${lot.id}:${outcome}:${lot.created_by_id}`);
      }
      if (scope === "channel") {
        const { data: channel, error } = await admin.from("private_channels").select("created_by_id").eq("id", lot.channel_id).maybeSingle();
        if (error) throw new Error(error.message);
        if (channel?.created_by_id) {
          const { count, error: sealedError } = await admin.from("bids").select("id", { count: "exact", head: true }).eq("lot_id", lot.id).eq("mode", "sealed");
          if (sealedError) throw new Error(sealedError.message);
          await createNotification(channel.created_by_id, "channel_owner", "sealed_round_closed", "Sealed round closed", `Sealed bidding for ${lot.name} is closed.`, {
            ...payload, sealed_bid_count: count || 0,
          }, `channel:${lot.id}:sealed-round-closed:${channel.created_by_id}`);
        }
      }
    }
  }
}

async function channelLot(lot: Record<string, any>, viewerId: number) {
  const admin = getSupabaseAdmin();
  const [{ data: bids, error: bidsError }, { count: extensionCount, error: extensionError }] = await Promise.all([
    admin.from("bids").select("id,user_id,amount,mode,created_at").eq("lot_id", lot.id).order("created_at", { ascending: false }).order("id", { ascending: false }),
    admin.from("bid_extension_audits").select("id", { count: "exact", head: true }).eq("lot_scope", "channel").eq("lot_id", lot.id),
  ]);
  if (bidsError) throw new Error(bidsError.message);
  if (extensionError) throw new Error(extensionError.message);

  const openBids = (bids || []).filter((bid) => bid.mode === "open");
  const sealedBids = (bids || []).filter((bid) => bid.mode === "sealed");
  const bidderIds = [...new Set(openBids.slice(0, 12).map((bid) => bid.user_id))];
  const { data: bidders, error: biddersError } = bidderIds.length
    ? await admin.from("users").select("id,full_name,business_name").in("id", bidderIds)
    : { data: [], error: null };
  if (biddersError) throw new Error(biddersError.message);
  const bidderNames = new Map((bidders || []).map((user) => [user.id, user.business_name || user.full_name]));
  const endsAt = new Date(lot.ends_at);
  const remaining = endsAt.getTime() - Date.now();

  return {
    id: lot.id,
    channel_id: lot.channel_id,
    name: lot.name,
    carat_weight: lot.carat_weight,
    origin: lot.origin,
    treatment: lot.treatment,
    certificate_lab: lot.certificate_lab,
    certificate_number: lot.certificate_number,
    image_url: lot.image_url,
    starting_bid: lot.starting_bid,
    current_bid: lot.current_bid,
    ends_at: endsAt.toISOString(),
    anti_sniping_seconds: lot.anti_sniping_seconds,
    anti_sniping_active: remaining >= 0 && remaining <= lot.anti_sniping_seconds * 1000,
    extension_count: extensionCount || 0,
    quick_increments: decodedJson(lot.quick_increments, [50, 100, 250]),
    open_bid_count: openBids.length,
    sealed_bid_count: sealedBids.length,
    your_sealed_bid_count: sealedBids.filter((bid) => bid.user_id === viewerId).length,
    open_history: openBids.slice(0, 12).map((bid) => ({
      id: bid.id,
      bidder: bidderNames.get(bid.user_id) || "Member",
      amount: bid.amount,
      created_at: asIso(bid.created_at),
    })),
  };
}

async function findPublicLot(id: number) {
  const { data, error } = await getSupabaseAdmin().from("public_gem_lots").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new HttpError(404, "Public auction lot not found.");
  return data;
}

async function findChannelLot(id: number, channelId?: number) {
  let query = getSupabaseAdmin().from("gem_lots").select("*").eq("id", id);
  if (channelId) query = query.eq("channel_id", channelId);
  const { data, error } = await query.maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new HttpError(404, "Auction lot not found.");
  return data;
}

async function channelAnnouncement(announcement: Record<string, any>) {
  const { data: author, error } = await getSupabaseAdmin()
    .from("users")
    .select("full_name")
    .eq("id", announcement.created_by_id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return { ...announcement, created_by_name: author?.full_name || "Channel admin", created_at: asIso(announcement.created_at) };
}

async function bidAudit(scope: "public" | "channel", lotId: number, viewerId?: number) {
  const admin = getSupabaseAdmin();
  const bidTable = scope === "public" ? "public_bids" : "bids";
  const [{ data: bids, error: bidsError }, { data: extensions, error: extensionsError }] = await Promise.all([
    admin.from(bidTable).select("*").eq("lot_id", lotId).order("id", { ascending: true }),
    admin.from("bid_extension_audits").select("*").eq("lot_scope", scope).eq("lot_id", lotId).order("id", { ascending: true }),
  ]);
  if (bidsError) throw new Error(bidsError.message);
  if (extensionsError) throw new Error(extensionsError.message);
  const records: Array<{
    id: number;
    kind: string;
    amount?: number | null;
    bidder_id?: number | null;
    mode?: string;
    extension_seconds?: number;
    previous_ends_at?: string | null;
    ends_at?: string | null;
    created_at: string | null;
  }> = (bids || []).map((bid) => ({
    id: bid.id,
    kind: "bid",
    ...(scope === "channel" ? { mode: bid.mode } : {}),
    amount: scope === "public" || bid.mode === "open" || bid.user_id === viewerId ? bid.amount : null,
    bidder_id: scope === "public" || bid.mode === "open" ? bid.user_id : null,
    created_at: asIso(bid.created_at),
  }));
  records.push(...(extensions || []).map((row) => ({
    id: row.id,
    kind: "extension",
    extension_seconds: row.extension_seconds,
    previous_ends_at: asIso(row.previous_ends_at),
    ends_at: asIso(row.new_ends_at),
    created_at: asIso(row.created_at),
  })));
  return records.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.id - b.id);
}

async function getBuyerWorkspace(user: UserProfile) {
  const admin = getSupabaseAdmin();
  const [{ data: publicBids, error: publicBidError }, { data: channelBids, error: channelBidError }] = await Promise.all([
    admin.from("public_bids").select("*").eq("user_id", user.id).order("created_at", { ascending: false }).limit(500),
    admin.from("bids").select("*").eq("user_id", user.id).order("created_at", { ascending: false }).limit(500),
  ]);
  if (publicBidError) throw new Error(publicBidError.message);
  if (channelBidError) throw new Error(channelBidError.message);

  const publicLotIds = [...new Set((publicBids || []).map((bid) => bid.lot_id))];
  const channelLotIds = [...new Set((channelBids || []).map((bid) => bid.lot_id))];
  const [{ data: publicLots, error: publicLotsError }, { data: privateLots, error: privateLotsError }] = await Promise.all([
    publicLotIds.length ? admin.from("public_gem_lots").select("*").in("id", publicLotIds) : Promise.resolve({ data: [], error: null }),
    channelLotIds.length ? admin.from("gem_lots").select("*").in("id", channelLotIds) : Promise.resolve({ data: [], error: null }),
  ]);
  if (publicLotsError) throw new Error(publicLotsError.message);
  if (privateLotsError) throw new Error(privateLotsError.message);

  const now = new Date();
  const activeBids: Record<string, any>[] = [];
  const wonLots: Record<string, any>[] = [];
  const bidHistory: Record<string, any>[] = [];

  for (const lot of publicLots || []) {
    const ownBids = (publicBids || []).filter((bid) => bid.lot_id === lot.id);
    const { data: topBid, error } = await admin.from("public_bids").select("*").eq("lot_id", lot.id).order("amount", { ascending: false }).order("id", { ascending: true }).limit(1).maybeSingle();
    if (error) throw new Error(error.message);
    const ended = new Date(lot.ends_at) <= now;
    const ownHighest = [...ownBids].sort((a, b) => b.amount - a.amount || a.id - b.id)[0];
    const reserveMet = lot.reserve_price == null || lot.current_bid >= lot.reserve_price;
    const won = Boolean(ended && topBid?.user_id === user.id && reserveMet);
    const status = won ? "won" : ended ? topBid?.user_id === user.id ? "unsold" : "closed" : topBid?.user_id === user.id ? "winning" : "outbid";
    const item = {
      ...await publicLot(lot),
      scope: "public",
      channel_id: null,
      channel_name: null,
      my_bid: ownHighest.amount,
      my_bid_count: ownBids.length,
      my_bid_at: asIso(ownHighest.created_at),
      my_bid_mode: "open",
      sealed_submitted: false,
      status,
      is_ended: ended,
      won,
      payment_deadline: won ? new Date(new Date(lot.ends_at).getTime() + 86400000).toISOString() : null,
    };
    activeBids.push(item);
    if (won) wonLots.push(item);
    for (const bid of ownBids) {
      bidHistory.push({
        id: bid.id, scope: "public", lot_id: lot.id, lot_name: lot.name, category: lot.category,
        carat_weight: lot.carat_weight, origin: lot.origin, treatment: lot.treatment,
        amount: bid.amount, mode: "open", created_at: asIso(bid.created_at),
      });
    }
  }

  const { data: memberships, error: membershipsError } = await admin.from("channel_members").select("*").eq("user_id", user.id);
  if (membershipsError) throw new Error(membershipsError.message);
  const approvedIds = (memberships || []).filter((item) => item.status === "approved").map((item) => item.channel_id);
  for (const lot of (privateLots || []).filter((item) => approvedIds.includes(item.channel_id))) {
    const ownBids = (channelBids || []).filter((bid) => bid.lot_id === lot.id);
    if (!ownBids.length) continue;
    const openBids = ownBids.filter((bid) => bid.mode === "open");
    const sealedBids = ownBids.filter((bid) => bid.mode === "sealed");
    const { data: topBid, error } = await admin.from("bids").select("*").eq("lot_id", lot.id).eq("mode", "open").order("amount", { ascending: false }).order("id", { ascending: true }).limit(1).maybeSingle();
    if (error) throw new Error(error.message);
    const channel = (memberships || []).find((item) => item.channel_id === lot.channel_id);
    const { data: channelInfo, error: channelError } = await admin.from("private_channels").select("name,invite_code").eq("id", lot.channel_id).maybeSingle();
    if (channelError) throw new Error(channelError.message);
    const ended = new Date(lot.ends_at) <= now;
    const ownHighest = [...(openBids.length ? openBids : sealedBids)].sort((a, b) => b.amount - a.amount || a.id - b.id)[0];
    const won = Boolean(ended && topBid?.user_id === user.id);
    const status = won ? "won" : ended ? "closed" : !openBids.length && sealedBids.length ? "sealed_submitted" : topBid?.user_id === user.id ? "winning" : "outbid";
    const item = {
      ...await channelLot(lot, user.id),
      scope: "channel",
      channel_name: channelInfo?.name || "Private channel",
      invite_code: channelInfo?.invite_code || null,
      my_bid: ownHighest.amount,
      my_bid_count: ownBids.length,
      my_bid_at: asIso(ownHighest.created_at),
      my_bid_mode: ownHighest.mode,
      sealed_submitted: sealedBids.length > 0,
      status,
      is_ended: ended,
      won,
      payment_deadline: won ? new Date(new Date(lot.ends_at).getTime() + 86400000).toISOString() : null,
    };
    activeBids.push(item);
    if (won) wonLots.push(item);
    for (const bid of ownBids) {
      bidHistory.push({
        id: bid.id, scope: "channel", channel_id: lot.channel_id, lot_id: lot.id, lot_name: lot.name,
        category: "Gemstone", carat_weight: lot.carat_weight, origin: lot.origin, treatment: lot.treatment,
        amount: bid.amount, mode: bid.mode, created_at: asIso(bid.created_at),
      });
    }
  }

  const { data: watchRows, error: watchError } = await admin.from("watchlist_entries").select("*").eq("user_id", user.id).order("created_at", { ascending: false });
  if (watchError) throw new Error(watchError.message);
  const watchedIds = (watchRows || []).map((row) => row.lot_id);
  const { data: watchedLots, error: watchedLotsError } = watchedIds.length
    ? await admin.from("public_gem_lots").select("*").in("id", watchedIds)
    : { data: [], error: null };
  if (watchedLotsError) throw new Error(watchedLotsError.message);
  const watchlist = await Promise.all((watchedLots || []).map(async (lot) => ({
    ...await publicLot(lot),
    scope: "public",
    watching_since: asIso(watchRows?.find((row) => row.lot_id === lot.id)?.created_at),
    is_ended: new Date(lot.ends_at) <= now,
  })));

  const channelRows = await Promise.all((memberships || []).map(async (membership) => {
    const { data: channel, error } = await admin.from("private_channels").select("*").eq("id", membership.channel_id).maybeSingle();
    if (error) throw new Error(error.message);
    if (!channel || !["approved", "pending"].includes(membership.status)) return null;
    return {
      status: membership.status,
      channel: {
        id: channel.id,
        name: channel.name,
        description: channel.description,
        invite_code: channel.invite_code,
        joined_at: asIso(membership.joined_at),
        is_owner: channel.created_by_id === user.id,
      },
    };
  }));
  const channelData = { approved: [], pending: [] } as { approved: Record<string, unknown>[]; pending: Record<string, unknown>[] };
  for (const row of channelRows) if (row) channelData[row.status as "approved" | "pending"].push(row.channel);

  activeBids.sort((a, b) => Number(a.is_ended) - Number(b.is_ended) || String(a.ends_at).localeCompare(String(b.ends_at)));
  wonLots.sort((a, b) => String(b.ends_at).localeCompare(String(a.ends_at)));
  bidHistory.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  return {
    server_time: now.toISOString(),
    account: {
      name: user.business_name || user.full_name,
      is_verified: user.is_verified,
      tier: user.is_verified ? "Registered member" : "Incomplete account",
      completed_transactions: user.completed_transactions || 0,
      has_business_name: Boolean(user.business_name),
      has_license_number: Boolean(user.ngja_license_number),
      bidding_limit: null,
      deposit_balance: null,
    },
    active_bids: activeBids,
    won_lots: wonLots,
    watchlist,
    channels: channelData,
    bid_history: bidHistory.slice(0, 500),
  };
}

async function handle(request: Request) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean);
  const method = request.method.toUpperCase();

  if (method === "GET" && path.join("/") === "time") {
    return json({ server_time: new Date().toISOString() });
  }

  const admin = getSupabaseAdmin();
  if (method === "GET" && path.join("/") === "public/lots") {
    let query = admin.from("public_gem_lots").select("*").gt("ends_at", new Date().toISOString());
    const category = url.searchParams.get("category")?.toLowerCase();
    if (category && category !== "all" && category !== "other") query = query.ilike("category", category);
    if (category === "other") query = query.not("category", "in", '("Sapphire","Ruby","Spinel")');
    if (url.searchParams.get("certified_only") === "true") query = query.not("certificate_lab", "is", null).not("certificate_number", "is", null);
    if (url.searchParams.get("ending_soon") === "true") query = query.lte("ends_at", new Date(Date.now() + 86400000).toISOString());
    const { data, error } = await query.order("ends_at", { ascending: true });
    if (error) throw new Error(error.message);
    return json(await serializePublicLots(data || []));
  }

  if (method === "GET" && path[0] === "public" && path[1] === "lots" && path[2] && path[3] === "audit") {
    const lotId = numericId(path[2], "lot ID");
    await findPublicLot(lotId);
    return json(await bidAudit("public", lotId));
  }

  if (method === "GET" && path[0] === "public" && path[1] === "lots" && path[2] && path.length === 3) {
    return json(await publicLot(await findPublicLot(numericId(path[2], "lot ID"))));
  }

  if (method === "GET" && path.join("/") === "seller/lots") {
    const user = await getCurrentUser(request);
    const [{ data: publicRows, error: publicError }, { data: privateRows, error: privateError }] = await Promise.all([
      admin.from("public_gem_lots").select("*").eq("created_by_id", user.id),
      admin.from("gem_lots").select("*").eq("created_by_id", user.id),
    ]);
    if (publicError) throw new Error(publicError.message);
    if (privateError) throw new Error(privateError.message);
    const result: Record<string, any>[] = (await serializePublicLots(publicRows || [])).map((lot, index) => {
      const source = (publicRows || [])[index];
      return {
        ...lot,
        scope: "public",
        channel_id: null,
        channel_name: null,
        invite_code: null,
        reserve_price: source.reserve_price,
        reserve_met: Boolean(source.reserve_price && source.current_bid >= source.reserve_price),
        is_ended: new Date(source.ends_at) <= new Date(),
        created_at: asIso(source.created_at),
      };
    });
    for (const lot of privateRows || []) {
      const { data: channel, error } = await admin.from("private_channels").select("name,invite_code").eq("id", lot.channel_id).maybeSingle();
      if (error) throw new Error(error.message);
      result.push({
        ...await channelLot(lot, user.id),
        category: "Gemstone",
        scope: "channel",
        channel_name: channel?.name || "Private channel",
        invite_code: channel?.invite_code || null,
        reserve_price: null,
        reserve_met: false,
        is_ended: new Date(lot.ends_at) <= new Date(),
        created_at: asIso(lot.created_at),
      });
    }
    result.sort((a, b) => a.ends_at.localeCompare(b.ends_at));
    return json({ lots: result, server_time: new Date().toISOString() });
  }

  if (method === "GET" && path.join("/") === "buyer/workspace") {
    return json(await getBuyerWorkspace(await getCurrentUser(request)));
  }

  if (method === "GET" && path.join("/") === "channels") {
    const user = await getCurrentUser(request);
    const { data: memberships, error } = await admin.from("channel_members").select("*").eq("user_id", user.id).eq("status", "approved");
    if (error) throw new Error(error.message);
    const result = await Promise.all((memberships || []).map(async (membership) => {
      const { data: channel, error: channelError } = await admin.from("private_channels").select("*").eq("id", membership.channel_id).maybeSingle();
      if (channelError) throw new Error(channelError.message);
      if (!channel) return null;
      const [{ count: memberCount, error: memberError }, { count: lotCount, error: lotError }] = await Promise.all([
        admin.from("channel_members").select("id", { count: "exact", head: true }).eq("channel_id", channel.id).eq("status", "approved"),
        admin.from("gem_lots").select("id", { count: "exact", head: true }).eq("channel_id", channel.id),
      ]);
      if (memberError) throw new Error(memberError.message);
      if (lotError) throw new Error(lotError.message);
      return {
        id: channel.id,
        name: channel.name,
        description: channel.description,
        invite_code: channel.invite_code,
        member_count: memberCount || 0,
        lot_count: lotCount || 0,
        is_owner: channel.created_by_id === user.id,
        can_announce: channel.created_by_id === user.id || membership.is_admin,
      };
    }));
    return json(result.filter(Boolean));
  }

  if (method === "POST" && path.join("/") === "channels") {
    const user = await getCurrentUser(request);
    const body = assert(z.object({ name: z.string().trim().min(3).max(100), description: z.string().max(500).optional().nullable() }), await readJson(request));
    const { data: channel, error } = await admin.from("private_channels").insert({
      name: body.name,
      description: body.description || null,
      invite_code: crypto.randomUUID().replace(/-/g, "").slice(0, 18),
      created_by_id: user.id,
    }).select("*").single();
    if (error) throw new Error(error.message);
    const { error: memberError } = await admin.from("channel_members").insert({ channel_id: channel.id, user_id: user.id, status: "approved" });
    if (memberError) throw new Error(memberError.message);
    return json({ id: channel.id, name: channel.name, description: channel.description, invite_code: channel.invite_code, member_count: 1, lot_count: 0, is_owner: true }, 201);
  }

  if (method === "POST" && path.join("/") === "channels/join") {
    const user = await getCurrentUser(request);
    const body = assert(z.object({ invite_code: z.string().trim().min(6).max(32) }), await readJson(request));
    const { data: channel, error } = await admin.from("private_channels").select("*").eq("invite_code", body.invite_code).maybeSingle();
    if (error) throw new Error(error.message);
    if (!channel) throw new HttpError(404, "That invite link is invalid or has expired.");
    const { data: membership, error: membershipError } = await admin.from("channel_members").select("*").eq("channel_id", channel.id).eq("user_id", user.id).maybeSingle();
    if (membershipError) throw new Error(membershipError.message);
    let pending = true;
    if (membership?.status === "approved") pending = false;
    else if (membership?.status === "pending") pending = true;
    else if (membership) {
      const { error: updateError } = await admin.from("channel_members").update({ status: "pending" }).eq("id", membership.id);
      if (updateError) throw new Error(updateError.message);
    } else {
      const { data: newMembership, error: insertError } = await admin.from("channel_members").insert({ channel_id: channel.id, user_id: user.id, status: "pending" }).select("id").single();
      if (insertError) throw new Error(insertError.message);
      await createNotification(channel.created_by_id, "channel_owner", "join_request", "New member request", `${user.full_name} requested to join ${channel.name}.`, { channel_id: channel.id, channel_name: channel.name, membership_id: newMembership.id, requester: user.full_name }, `channel:${channel.id}:join-request:${newMembership.id}`);
    }
    const [{ count: memberCount, error: memberError }, { count: lotCount, error: lotError }] = await Promise.all([
      admin.from("channel_members").select("id", { count: "exact", head: true }).eq("channel_id", channel.id).eq("status", "approved"),
      admin.from("gem_lots").select("id", { count: "exact", head: true }).eq("channel_id", channel.id),
    ]);
    if (memberError) throw new Error(memberError.message);
    if (lotError) throw new Error(lotError.message);
    return json({ id: channel.id, name: channel.name, description: channel.description, invite_code: channel.invite_code, member_count: memberCount || 0, lot_count: lotCount || 0, is_owner: channel.created_by_id === user.id, pending_approval: pending });
  }

  if (method === "GET" && path[0] === "channels" && path[1] && path[2] === "member-requests") {
    const user = await getCurrentUser(request);
    const channelId = numericId(path[1], "channel ID");
    const { data: channel, error: channelError } = await admin.from("private_channels").select("created_by_id").eq("id", channelId).maybeSingle();
    if (channelError) throw new Error(channelError.message);
    if (!channel) throw new HttpError(404, "Private channel not found.");
    if (channel.created_by_id !== user.id) throw new HttpError(403, "Only the channel owner can review join requests.");
    const { data: requests, error } = await admin.from("channel_members").select("*").eq("channel_id", channelId).eq("status", "pending");
    if (error) throw new Error(error.message);
    const result = await Promise.all((requests || []).map(async (membership) => {
      const { data: member, error: memberError } = await admin.from("users").select("full_name,business_name,phone_number").eq("id", membership.user_id).maybeSingle();
      if (memberError) throw new Error(memberError.message);
      return { membership_id: membership.id, user_id: membership.user_id, full_name: member?.full_name || "Member", business_name: member?.business_name, phone_number: member?.phone_number };
    }));
    return json(result);
  }

  if (method === "POST" && path[0] === "channels" && path[1] && path[2] === "member-requests" && path[3]) {
    const user = await getCurrentUser(request);
    const channelId = numericId(path[1], "channel ID");
    const membershipId = numericId(path[3], "membership ID");
    const body = assert(z.object({ decision: z.enum(["approved", "rejected"]) }), await readJson(request));
    const { data: channel, error: channelError } = await admin.from("private_channels").select("*").eq("id", channelId).maybeSingle();
    if (channelError) throw new Error(channelError.message);
    if (!channel) throw new HttpError(404, "Private channel not found.");
    if (channel.created_by_id !== user.id) throw new HttpError(403, "Only the channel owner can review join requests.");
    const { data: membership, error: membershipError } = await admin.from("channel_members").select("*").eq("id", membershipId).eq("channel_id", channelId).eq("status", "pending").maybeSingle();
    if (membershipError) throw new Error(membershipError.message);
    if (!membership) throw new HttpError(404, "Pending member request not found.");
    const { error } = await admin.from("channel_members").update({ status: body.decision }).eq("id", membershipId);
    if (error) throw new Error(error.message);
    if (body.decision === "approved") {
      await createNotification(membership.user_id, "buyer", "channel_approved", "Channel request approved", `Your request to join ${channel.name} was approved.`, { channel_id: channel.id, channel_name: channel.name }, `channel:${channel.id}:approved:${membership.id}`);
    }
    return json({ message: `Member request ${body.decision}.`, membership_id: membership.id, status: body.decision });
  }

  if (path[0] === "groups" && path[1] && path[2] === "announcements" && (method === "GET" || method === "POST")) {
    const user = await getCurrentUser(request);
    const channelId = numericId(path[1], "channel ID");
    const { channel, membership } = await requireChannelMember(channelId, user.id);
    if (method === "GET") {
      const { data, error } = await admin.from("channel_announcements").select("*").eq("group_id", channelId).order("is_pinned", { ascending: false }).order("created_at", { ascending: false }).order("id", { ascending: false });
      if (error) throw new Error(error.message);
      return json({ group_id: channelId, announcements: await Promise.all((data || []).map(channelAnnouncement)) });
    }
    const body = assert(z.object({
      title: z.string().trim().min(3).max(120),
      message: z.string().trim().min(8).max(2000),
      category: z.enum(["Heat Treatment / Batch", "New Lot / Schedule", "Rule / General"]),
      is_pinned: z.boolean().default(false),
    }), await readJson(request));
    if (channel.created_by_id !== user.id && !membership.is_admin) throw new HttpError(403, "Only a channel owner or admin can post announcements.");
    if (body.is_pinned) {
      const { error } = await admin.from("channel_announcements").update({ is_pinned: false }).eq("group_id", channelId).eq("is_pinned", true);
      if (error) throw new Error(error.message);
    }
    const { data: announcement, error } = await admin.from("channel_announcements").insert({
      group_id: channelId,
      created_by_id: user.id,
      ...body,
    }).select("*").single();
    if (error) throw new Error(error.message);
    const serialized = await channelAnnouncement(announcement);
    await createEvent(`channel:${channelId}`, "announcement_created", { channel_id: channelId, announcement: serialized });
    const { data: recipients, error: recipientsError } = await admin.from("channel_members").select("user_id").eq("channel_id", channelId).eq("status", "approved");
    if (recipientsError) throw new Error(recipientsError.message);
    for (const recipient of recipients || []) {
      await createNotification(recipient.user_id, "buyer", "channel_announcement", `Announcement · ${channel.name}`, `${announcement.title}: ${announcement.message}`, {
        channel_id: channelId, channel_name: channel.name, announcement_id: announcement.id,
        title: announcement.title, category: announcement.category, is_pinned: announcement.is_pinned,
      }, `group:${channelId}:announcement:${announcement.id}:${recipient.user_id}`);
    }
    return json({ message: "Announcement posted to the group.", announcement: serialized }, 201);
  }

  if (path[0] === "channels" && path[1] && path[2] === "lots" && path.length === 3 && method === "GET") {
    const user = await getCurrentUser(request);
    const channelId = numericId(path[1], "channel ID");
    const { channel } = await requireChannelMember(channelId, user.id);
    const { data, error } = await admin.from("gem_lots").select("*").eq("channel_id", channelId).order("ends_at", { ascending: true });
    if (error) throw new Error(error.message);
    return json({ channel: { id: channel.id, name: channel.name }, lots: await Promise.all((data || []).map((lot) => channelLot(lot, user.id))) });
  }

  if (method === "POST" && path[0] === "channels" && path[1] && path[2] === "lots" && path.length === 3) {
    const user = await getCurrentUser(request);
    const channelId = numericId(path[1], "channel ID");
    const { channel, membership } = await requireChannelMember(channelId, user.id);
    if (channel.created_by_id !== user.id && !membership.is_admin) {
      throw new HttpError(403, "Only the channel owner or an admin can create auction lots.");
    }
    const body = assert(channelLotSchema, await readJson(request));
    if (new Date(body.ends_at) <= new Date()) throw new HttpError(422, "The auction end time must be in the future.");
    const { data: lot, error } = await admin.from("gem_lots").insert({
      channel_id: channelId,
      created_by_id: user.id,
      ...body,
      image_url: body.image_url || null,
      current_bid: body.starting_bid,
      quick_increments: JSON.stringify(body.quick_increments),
    }).select("*").single();
    if (error) throw new Error(error.message);
    await createNotification(user.id, "channel_owner", "lot_live", "Lot is live in your channel", `${lot.name} is ready for bids in ${channel.name}.`, {
      lot_id: lot.id, lot_name: lot.name, scope: "channel", channel_id: channelId, current_bid: lot.current_bid, ends_at: lot.ends_at,
    }, `channel:${channelId}:lot-live:${lot.id}`);
    return json(await channelLot(lot, user.id), 201);
  }

  if (method === "POST" && path[0] === "public" && path[1] === "lots" && path[2] && path[3] === "bids") {
    const user = await getCurrentUser(request);
    const lotId = numericId(path[2], "lot ID");
    const body = assert(bidSchema, await readJson(request));
    if (body.mode !== "open") throw new HttpError(422, "Public marketplace bids are open bids.");
    const lot = await findPublicLot(lotId);
    const { data: previousBid, error: previousError } = await admin.from("public_bids").select("user_id").eq("lot_id", lotId).order("amount", { ascending: false }).order("id", { ascending: true }).limit(1).maybeSingle();
    if (previousError) throw new Error(previousError.message);
    const { data: result, error: bidError } = await admin.rpc("place_public_bid", {
      p_lot_id: lotId, p_user_id: user.id, p_amount: body.amount, p_idempotency_key: body.idempotency_key,
    });
    if (bidError) throw new HttpError(409, bidError.message);
    const refreshed = await findPublicLot(lotId);
    if (!result.idempotent_replay) {
      await createEvent(`public:lot:${lotId}`, "bid_placed", {
        lot_id: lotId, bid_id: result.bid_id, amount: body.amount, bidder_id: user.id,
        current_bid: refreshed.current_bid, ends_at: refreshed.ends_at,
      });
      if (previousBid && previousBid.user_id !== user.id) {
        await createNotification(previousBid.user_id, "buyer", "outbid", "You have been outbid", `A higher bid was placed on ${lot.name}.`, {
          lot_id: lotId, lot_name: lot.name, scope: "public", current_bid: body.amount,
        }, `public:${lotId}:outbid:${result.bid_id}:${previousBid.user_id}`);
      }
      if (lot.created_by_id) {
        const bidCount = await admin.from("public_bids").select("id", { count: "exact", head: true }).eq("lot_id", lotId);
        if (bidCount.error) throw new Error(bidCount.error.message);
        const kind = bidCount.count === 1 ? "first_bid" : "high_bid";
        await createNotification(lot.created_by_id, "seller", kind, "New public bid", `A new high bid was placed on ${lot.name}.`, {
          lot_id: lotId, lot_name: lot.name, amount: body.amount, scope: "public",
        }, `public:${lotId}:${kind}:${result.bid_id}`);
        if (lot.reserve_price) {
          const reserveMet = body.amount >= lot.reserve_price;
          await createNotification(lot.created_by_id, "seller", reserveMet ? "reserve_met" : "reserve_not_met", "Reserve status changed", `${lot.name}: reserve ${reserveMet ? "met" : "not met"}.`, {
            lot_id: lotId, amount: body.amount, scope: "public",
          }, `public:${lotId}:reserve:${result.bid_id}`);
        }
      }
      const { data: watchers, error: watcherError } = await admin.from("watchlist_entries").select("user_id").eq("lot_id", lotId);
      if (watcherError) throw new Error(watcherError.message);
      for (const watcher of watchers || []) {
        await createNotification(watcher.user_id, "buyer", "watchlist_bid", "Watchlist lot update", `${lot.name} has a new bid.`, {
          lot_id: lotId, lot_name: lot.name, scope: "public", current_bid: body.amount,
        }, `public:${lotId}:watch:${result.bid_id}:${watcher.user_id}`);
      }
      if (result.anti_sniping_extended) {
        await notifyWatchersAndBidders(refreshed, "public", "extension", "Auction time extended", `A late bid extended ${lot.name} by ${lot.anti_sniping_seconds} seconds.`, `extension:${result.bid_id}`);
      }
    }
    return json({
      message: result.idempotent_replay ? "Bid already accepted." : "Public bid accepted.",
      idempotent_replay: Boolean(result.idempotent_replay),
      anti_sniping_extended: Boolean(result.anti_sniping_extended),
      lot: await publicLot(refreshed),
    }, result.idempotent_replay ? 200 : 201);
  }

  if (method === "POST" && path[0] === "lots" && path[1] && path[2] === "bids") {
    const user = await getCurrentUser(request);
    const lotId = numericId(path[1], "lot ID");
    const body = assert(bidSchema, await readJson(request));
    const lot = await findChannelLot(lotId);
    await requireChannelMember(lot.channel_id, user.id);
    const { data: previousBid, error: previousError } = await admin.from("bids").select("user_id").eq("lot_id", lotId).eq("mode", "open").order("amount", { ascending: false }).order("id", { ascending: true }).limit(1).maybeSingle();
    if (previousError) throw new Error(previousError.message);
    const { data: result, error: bidError } = await admin.rpc("place_channel_bid", {
      p_lot_id: lotId, p_user_id: user.id, p_amount: body.amount, p_mode: body.mode, p_idempotency_key: body.idempotency_key,
    });
    if (bidError) throw new HttpError(409, bidError.message);
    const refreshed = await findChannelLot(lotId);
    if (!result.idempotent_replay) {
      await createEvent(`channel:${lot.channel_id}`, "bid_placed", {
        lot_id: lotId,
        ...(body.mode === "open" ? { bid_id: result.bid_id, bidder_id: user.id } : {}),
        mode: body.mode,
        amount: body.mode === "open" ? body.amount : null,
        current_bid: refreshed.current_bid,
        ends_at: refreshed.ends_at,
      });
      if (body.mode === "open" && previousBid && previousBid.user_id !== user.id) {
        await createNotification(previousBid.user_id, "buyer", "outbid", "You have been outbid", `A higher bid was placed on ${lot.name}.`, {
          lot_id: lotId, lot_name: lot.name, scope: "channel", channel_id: lot.channel_id, current_bid: body.amount,
        }, `channel:${lotId}:outbid:${result.bid_id}:${previousBid.user_id}`);
      }
      const { data: channel, error: channelError } = await admin.from("private_channels").select("created_by_id").eq("id", lot.channel_id).maybeSingle();
      if (channelError) throw new Error(channelError.message);
      if (channel?.created_by_id) {
        const { count: openBidCount, error: openBidError } = await admin.from("bids").select("id", { count: "exact", head: true }).eq("lot_id", lotId).eq("mode", "open");
        if (openBidError) throw new Error(openBidError.message);
        const kind = body.mode === "sealed" ? "sealed_bid_received" : openBidCount === 1 ? "first_bid" : "high_bid";
        await createNotification(channel.created_by_id, "channel_owner", kind, "Live channel bid update", `${lot.name} received a ${body.mode === "sealed" ? "sealed" : "new high"} bid.`, {
          lot_id: lotId, lot_name: lot.name, scope: "channel", channel_id: lot.channel_id,
          current_bid: refreshed.current_bid, ends_at: refreshed.ends_at,
        }, `channel:${lotId}:${kind}:${result.bid_id}`);
      }
      if (result.anti_sniping_extended) {
        await notifyWatchersAndBidders(refreshed, "channel", "extension", "Auction time extended", `A late bid extended ${lot.name} by ${lot.anti_sniping_seconds} seconds.`, `extension:${result.bid_id}`);
      }
    }
    return json({
      message: result.idempotent_replay ? "Bid already accepted." : "Bid accepted.",
      bid_mode: result.bid_mode || body.mode,
      idempotent_replay: Boolean(result.idempotent_replay),
      anti_sniping_extended: Boolean(result.anti_sniping_extended),
      lot: await channelLot(refreshed, user.id),
    }, result.idempotent_replay ? 200 : 201);
  }

  if (method === "POST" && path.join("/") === "public/lots") {
    const user = await getCurrentUser(request);
    const body = assert(publicLotSchema, await readJson(request));
    if (new Date(body.ends_at) <= new Date()) throw new HttpError(422, "The auction end time must be in the future.");
    const { data: lot, error } = await admin.from("public_gem_lots").insert({
      ...body,
      certificate_lab: body.certificate_lab || null,
      certificate_number: body.certificate_number || null,
      image_url: body.image_url || null,
      reserve_price: body.reserve_price || null,
      quick_increments: JSON.stringify(body.quick_increments),
      current_bid: body.starting_bid,
      created_by_id: user.id,
    }).select("*").single();
    if (error) throw new Error(error.message);
    return json(await publicLot(lot), 201);
  }

  if (method === "GET" && path[0] === "channels" && path[1] && path[2] === "lots" && path[3] && path[4] === "audit") {
    const user = await getCurrentUser(request);
    const channelId = numericId(path[1], "channel ID");
    const lotId = numericId(path[3], "lot ID");
    await requireChannelMember(channelId, user.id);
    await findChannelLot(lotId, channelId);
    return json(await bidAudit("channel", lotId, user.id));
  }

  if (method === "GET" && path[0] === "notifications" && path[1] && path[1] !== "preferences") {
    const user = await getCurrentUser(request);
    const notificationId = numericId(path[1], "notification ID");
    const body = assert(z.object({ read: z.boolean().default(true) }), await readJson(request));
    const { data, error } = await admin.from("notifications").update({ read_at: body.read ? new Date().toISOString() : null }).eq("id", notificationId).eq("user_id", user.id).select("id,read_at").maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new HttpError(404, "Notification not found.");
    return json({ id: data.id, read: Boolean(data.read_at) });
  }

  if (method === "PATCH" && path[0] === "notifications" && path[1]) {
    const user = await getCurrentUser(request);
    const notificationId = numericId(path[1], "notification ID");
    const body = assert(z.object({ read: z.boolean().default(true) }), await readJson(request));
    const { data, error } = await admin.from("notifications").update({ read_at: body.read ? new Date().toISOString() : null }).eq("id", notificationId).eq("user_id", user.id).select("id,read_at").maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new HttpError(404, "Notification not found.");
    return json({ id: data.id, read: Boolean(data.read_at) });
  }

  if (method === "POST" && path.join("/") === "notifications/read-all") {
    const user = await getCurrentUser(request);
    const { error } = await admin.from("notifications").update({ read_at: new Date().toISOString() }).eq("user_id", user.id).is("read_at", null);
    if (error) throw new Error(error.message);
    return json({ message: "All notifications marked read." });
  }

  if (path.join("/") === "notifications/preferences" && method === "GET") {
    const user = await getCurrentUser(request);
    const { data, error } = await admin.from("notification_preferences").select("*").eq("user_id", user.id).maybeSingle();
    if (error) throw new Error(error.message);
    if (data) return json(data);
    const { data: created, error: insertError } = await admin.from("notification_preferences").insert({ user_id: user.id }).select("*").single();
    if (insertError) throw new Error(insertError.message);
    return json(created);
  }

  if (path.join("/") === "notifications/preferences" && method === "PUT") {
    const user = await getCurrentUser(request);
    const body = assert(z.object({
      sound_enabled: z.boolean().default(false),
      toast_enabled: z.boolean().default(true),
      channel_enabled: z.boolean().default(true),
      quiet_start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
      quiet_end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
      timezone_name: z.string().max(64).default("Asia/Colombo"),
    }), await readJson(request));
    const { error } = await admin.from("notification_preferences").upsert({ user_id: user.id, ...body });
    if (error) throw new Error(error.message);
    return json({ message: "Notification preferences saved." });
  }

  if (method === "GET" && path[0] === "notifications" && path.length === 1) {
    const user = await getCurrentUser(request);
    await processTimeNotifications();
    const role = url.searchParams.get("role");
    if (role && !["buyer", "seller", "channel_owner"].includes(role)) throw new HttpError(422, "Invalid notification role.");
    const limit = Math.min(250, Math.max(1, Number(url.searchParams.get("limit") || 100)));
    let query = admin.from("notifications").select("*").eq("user_id", user.id).order("id", { ascending: false }).limit(limit);
    if (role) query = query.eq("role", role);
    if (url.searchParams.get("unread_only") === "true") query = query.is("read_at", null);
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    const { count, error: countError } = await admin.from("notifications").select("id", { count: "exact", head: true }).eq("user_id", user.id).is("read_at", null);
    if (countError) throw new Error(countError.message);
    const unreadByRole: Record<string, number> = {};
    for (const roleName of ["buyer", "seller", "channel_owner"]) {
      const { count: roleCount, error: roleError } = await admin.from("notifications").select("id", { count: "exact", head: true }).eq("user_id", user.id).eq("role", roleName).is("read_at", null);
      if (roleError) throw new Error(roleError.message);
      unreadByRole[roleName] = roleCount || 0;
    }
    return json({
      server_time: new Date().toISOString(),
      unread_count: count || 0,
      notifications: (data || []).map((row) => ({
        id: row.id, role: row.role, kind: row.kind, title: row.title, message: row.message,
        data: decodedJson(row.data_json, {}), read: Boolean(row.read_at), created_at: asIso(row.created_at),
      })),
      unread_by_role: unreadByRole,
    });
  }

  if (method === "GET" && path[0] === "public" && path[1] === "lots" && path[2] && path[3] === "watchlist") {
    const user = await getCurrentUser(request);
    const lotId = numericId(path[2], "lot ID");
    const { data, error } = await admin.from("watchlist_entries").select("id").eq("user_id", user.id).eq("lot_id", lotId).maybeSingle();
    if (error) throw new Error(error.message);
    return json({ watching: Boolean(data) });
  }

  if (method === "POST" && path[0] === "public" && path[1] === "lots" && path[2] && path[3] === "watchlist") {
    const user = await getCurrentUser(request);
    const lotId = numericId(path[2], "lot ID");
    const body = assert(z.object({ watching: z.boolean() }), await readJson(request));
    const lot = await findPublicLot(lotId);
    if (body.watching) {
      const { error } = await admin.from("watchlist_entries").upsert({ user_id: user.id, lot_id: lotId }, { onConflict: "user_id,lot_id", ignoreDuplicates: true });
      if (error) throw new Error(error.message);
      if (lot.created_by_id) await createNotification(lot.created_by_id, "seller", "watchlist_added", "Lot added to a buyer watchlist", `A buyer is watching ${lot.name}.`, {
        lot_id: lot.id, lot_name: lot.name, scope: "public",
      }, `public:${lot.id}:watchlisted:${user.id}`);
    } else {
      const { error } = await admin.from("watchlist_entries").delete().eq("user_id", user.id).eq("lot_id", lotId);
      if (error) throw new Error(error.message);
    }
    return json({ watching: body.watching });
  }

  if (method === "POST" && path[0] === "public" && path[1] === "lots" && path[2] && path[3] === "inquiries") {
    const user = await getCurrentUser(request);
    const lot = await findPublicLot(numericId(path[2], "lot ID"));
    const body = assert(z.object({ message: z.string().trim().min(8).max(1000) }), await readJson(request));
    if (lot.created_by_id) {
      await createNotification(lot.created_by_id, "seller", "gem_inquiry", "New gem inquiry", `${user.full_name} asked about ${lot.name}: ${body.message}`, {
        lot_id: lot.id, lot_name: lot.name, buyer_id: user.id,
      }, `public:${lot.id}:inquiry:${user.id}:${Date.now()}`);
    }
    return json({ message: "Inquiry sent to the seller." }, 201);
  }

  if (method === "POST" && path[0] === "channels" && path[1] && path[2] === "lots" && path[3] && path[4] === "inquiries") {
    const user = await getCurrentUser(request);
    const channelId = numericId(path[1], "channel ID");
    const lotId = numericId(path[3], "lot ID");
    const { channel } = await requireChannelMember(channelId, user.id);
    const lot = await findChannelLot(lotId, channelId);
    const body = assert(z.object({ message: z.string().trim().min(8).max(1000) }), await readJson(request));
    const eventKey = `channel:${channelId}:inquiry:${lotId}:${user.id}:${Date.now()}`;
    if (lot.created_by_id && lot.created_by_id !== user.id) {
      await createNotification(lot.created_by_id, "seller", "gem_inquiry", "New private-channel gem inquiry", `${user.full_name} asked about ${lot.name}: ${body.message}`, {
        lot_id: lot.id, lot_name: lot.name, buyer_id: user.id, scope: "channel", channel_id: channelId,
      }, eventKey);
    }
    if (channel.created_by_id !== user.id && channel.created_by_id !== lot.created_by_id) {
      await createNotification(channel.created_by_id, "channel_owner", "gem_inquiry", "Private-channel inspection request", `${user.full_name} asked about ${lot.name}: ${body.message}`, {
        lot_id: lot.id, lot_name: lot.name, buyer_id: user.id, scope: "channel", channel_id: channelId,
      }, `${eventKey}:owner`);
    }
    return json({ message: "Inspection request sent to the lot seller." }, 201);
  }

  if (method === "POST" && path[0] === "channels" && path[1] && path[2] === "lots" && path[3] && path[4] === "flags") {
    const user = await getCurrentUser(request);
    const channelId = numericId(path[1], "channel ID");
    const lotId = numericId(path[3], "lot ID");
    const { channel } = await requireChannelMember(channelId, user.id);
    const lot = await findChannelLot(lotId, channelId);
    const body = assert(z.object({ reason: z.string().trim().min(8).max(1000) }), await readJson(request));
    await createNotification(channel.created_by_id, "channel_owner", "rule_flag", "Channel rule or dispute flag", `${user.full_name} flagged ${lot.name}: ${body.reason}`, {
      channel_id: channelId, lot_id: lotId, lot_name: lot.name, reporter_id: user.id,
    }, `channel:${channelId}:flag:${lotId}:${user.id}:${Date.now()}`);
    return json({ message: "Flag sent to the channel owner." }, 201);
  }

  if (method === "GET" && path.join("/") === "live/events") {
    const user = await getCurrentUser(request);
    const afterId = Math.max(0, Number(url.searchParams.get("after_id") || 0));
    const { data: memberships, error: membershipsError } = await admin.from("channel_members").select("channel_id").eq("user_id", user.id).eq("status", "approved");
    if (membershipsError) throw new Error(membershipsError.message);
    const topics = new Set([`user:${user.id}`, ...(memberships || []).map((item) => `channel:${item.channel_id}`)]);
    const { data: rows, error } = await admin.from("realtime_events").select("*").gt("id", afterId).order("id", { ascending: true }).limit(250);
    if (error) throw new Error(error.message);
    const events = (rows || []).filter((row) => topics.has(row.topic) || row.topic.startsWith("public:")).map((row) => ({
      id: row.id, topic: row.topic, type: row.event_type, data: row.payload_json, created_at: asIso(row.created_at),
    }));
    return json({ server_time: new Date().toISOString(), last_id: rows?.at(-1)?.id || afterId, events });
  }

  throw new HttpError(404, "API endpoint not found.");
}

export async function GET(request: Request) {
  try {
    return await handle(request);
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: Request) {
  try {
    return await handle(request);
  } catch (error) {
    return fail(error);
  }
}

export async function PUT(request: Request) {
  try {
    return await handle(request);
  } catch (error) {
    return fail(error);
  }
}

export async function PATCH(request: Request) {
  try {
    return await handle(request);
  } catch (error) {
    return fail(error);
  }
}
