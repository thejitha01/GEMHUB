const SESSION_KEY = "facet.session";
const TOKEN_KEY = "facet.accessToken";
const REFRESH_MS = 15000;
const PUBLIC_LOTS_REFRESH_MS = 60000;
const DEFAULT_IMAGE = "https://images.unsplash.com/photo-1617038220319-276d3cfab638?auto=format&fit=crop&w=1000&q=85";
const LKR_PER_USD = 300;
const EVENT_CURSOR_KEY = "facet.liveEventCursor";

const ui = {
  authDialog: document.querySelector("#auth-dialog"),
  signInForm: document.querySelector("#signin-form"),
  registerForm: document.querySelector("#register-form"),
  authOpen: document.querySelector("#auth-open"),
  signOut: document.querySelector("#sign-out"),
  channels: document.querySelector("#channel-list"),
  roomTitle: document.querySelector("#room-title"),
  roomDescription: document.querySelector("#room-description"),
  roomActions: document.querySelector("#room-actions"),
  roomStats: document.querySelector("#room-stats"),
  memberCount: document.querySelector("#member-count"),
  lotCount: document.querySelector("#active-lot-count"),
  lots: document.querySelector("#lot-grid"),
  empty: document.querySelector("#room-empty"),
  roomTabs: document.querySelector("#channel-room-tabs"),
  lotsView: document.querySelector("#room-lots-view"),
  announcementsView: document.querySelector("#room-announcements-view"),
  announcementBanner: document.querySelector("#channel-pinned-announcement"),
  announcementCount: document.querySelector("#channel-announcement-count"),
  announcementForm: document.querySelector("#announcement-form"),
  announcementFormMessage: document.querySelector("#announcement-form-message"),
  announcementState: document.querySelector("#announcement-state"),
  announcementsList: document.querySelector("#channel-announcement-list"),
  feedback: document.querySelector("#room-feedback"),
  createChannelDialog: document.querySelector("#channel-dialog"),
  channelForm: document.querySelector("#channel-form"),
  createLotDialog: document.querySelector("#lot-dialog"),
  lotForm: document.querySelector("#lot-form"),
  joinCode: document.querySelector("#invite-code-input"),
  joinMessage: document.querySelector("#join-message"),
  inviteCopy: document.querySelector("#invite-copy"),
  inviteWhatsapp: document.querySelector("#invite-whatsapp"),
  apiStatus: document.querySelector("#api-status"),
  publicGrid: document.querySelector("#public-lot-grid"),
  publicStatus: document.querySelector("#public-status"),
  publicEmpty: document.querySelector("#public-empty"),
  detailDialog: document.querySelector("#lot-detail-dialog"),
  requestsDialog: document.querySelector("#member-requests-dialog"),
  requestsList: document.querySelector("#requests-list"),
  notificationDialog: document.querySelector("#notification-dialog"),
  notificationsList: document.querySelector("#notification-list")
};

const dashboardLoader = document.querySelector("#dashboard-loader");
const dashboardLoaderMessage = document.querySelector("#dashboard-loader-message");
let activeDashboardLoads = 0;
if (!dashboardLoader || !dashboardLoaderMessage) throw new Error("The shared dashboard loader markup is missing.");

window.showDashboardLoader = (message) => {
  if (activeDashboardLoads === 0) dashboardLoaderMessage.textContent = message;
  activeDashboardLoads += 1;
  dashboardLoader.classList.remove("is-hidden");
  dashboardLoader.setAttribute("aria-busy", "true");
  document.body.classList.add("dashboard-is-loading");
};

window.hideDashboardLoader = () => {
  if (activeDashboardLoads === 0) return;
  activeDashboardLoads -= 1;
  if (activeDashboardLoads > 0) return;
  dashboardLoader.classList.add("is-hidden");
  dashboardLoader.setAttribute("aria-busy", "false");
  document.body.classList.remove("dashboard-is-loading");
};

let channels = [];
let activeChannel = null;
let lots = [];
let announcements = [];
let activeRoomTab = "lots";
let publicLots = [];
let publicCategory = "all";
let publicSearch = "";
let currentView = "public";
let detailLot = null;
let detailSource = "public";
let displayCurrency = localStorage.getItem("facet.currency") === "LKR" ? "LKR" : "USD";
localStorage.setItem("facet.currency", displayCurrency);
let serverClockOffsetMs = 0;
let liveSocket = null;
let liveSocketAuthenticated = false;
let liveConnected = false;
let liveEventCursor = Number(localStorage.getItem(EVENT_CURSOR_KEY) || 0);
let notificationRole = "buyer";
let unreadOnly = false;
let notificationPreferences = { sound_enabled: false, toast_enabled: true, channel_enabled: true, quiet_start: null, quiet_end: null, timezone_name: "Asia/Colombo" };
let notificationRows = [];
const idempotencyKeys = new Map();
let pendingInvite = new URLSearchParams(location.search).get("invite");
let pollTimer = null;
let busyLots = new Set();
const bidModes = new Map();
let publicLotsPromise = null;
let publicLotsInFlightUrl = "";
let publicLotsRequestId = 0;
let publicLotsLoadedUrl = "";
let roomRefreshInFlight = false;

function session() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); }
  catch { return null; }
}

function verified() {
  return Boolean(session()?.is_verified && localStorage.getItem(TOKEN_KEY));
}

function headers() {
  const token = localStorage.getItem(TOKEN_KEY);
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function request(path, options = {}) {
  return apiFetchJson(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...headers(), ...options.headers }
  });
}

function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function money(amount) {
  const converted = displayCurrency === "LKR" ? Number(amount || 0) * LKR_PER_USD : Number(amount || 0);
  const currency = displayCurrency;
  return new Intl.NumberFormat(currency === "USD" ? "en-US" : "en-LK", { style: "currency", currency, maximumFractionDigits: 0 }).format(converted);
}

function displayToUsd(amount) {
  return displayCurrency === "LKR" ? amount / LKR_PER_USD : amount;
}

function updateCurrencyControls(previousCurrency) {
  const nextCurrency = displayCurrency === "USD" ? "LKR" : "USD";
  const toggle = document.querySelector("#currency-toggle");
  toggle.textContent = displayCurrency;
  toggle.setAttribute("aria-label", `Displayed currency: ${displayCurrency}. Switch to ${nextCurrency}.`);
  toggle.title = `Switch to ${nextCurrency}. Display rate: LKR 300 per USD; auction amounts are stored in USD.`;
  document.querySelectorAll("[data-currency-label]").forEach((label) => {
    label.textContent = displayCurrency;
  });
  document.querySelector("#detail-bid-currency").textContent = displayCurrency === "USD" ? "$" : "LKR ";
  document.querySelector("#detail-bid-amount").step = displayCurrency === "USD" ? "0.01" : "1";
  document.querySelector("#buyer-currency-note").textContent = displayCurrency;
  document.querySelector("#seller-currency-note").textContent = displayCurrency;
  if (previousCurrency !== displayCurrency) {
    const lotStartingBid = document.querySelector("#lot-form [name=starting_bid]");
    if (lotStartingBid?.value) {
      const usd = previousCurrency === "LKR" ? Number(lotStartingBid.value) / LKR_PER_USD : Number(lotStartingBid.value);
      lotStartingBid.value = String(displayCurrency === "LKR" ? Math.round(usd * LKR_PER_USD) : usd);
    }
    window.setSellerDisplayCurrency?.(previousCurrency, displayCurrency);
  }
}

function serverNow() {
  return Date.now() + serverClockOffsetMs;
}

async function syncServerClock(serverTime = null) {
  try {
    const timeData = serverTime ? { server_time: serverTime } : await request("/api/time");
    const parsed = new Date(timeData.server_time).getTime();
    if (Number.isFinite(parsed)) serverClockOffsetMs = parsed - Date.now();
  } catch { /* Local countdowns continue until the API responds. */ }
}

function renderPublicLots() {
  const filtered = publicLots.filter((lot) => `${lot.name} ${lot.category} ${lot.origin} ${lot.treatment} ${lot.certificate_lab || ""}`.toLowerCase().includes(publicSearch));
  document.querySelector("#public-lot-total").textContent = `${filtered.length} ${filtered.length === 1 ? "lot" : "lots"}`;
  ui.publicEmpty.classList.toggle("is-hidden", filtered.length > 0);
  ui.publicGrid.innerHTML = filtered.map((lot, index) => {
    const certified = lot.is_certified;
    const photo = lot.image_url || DEFAULT_IMAGE;
    return `<article class="public-lot-card" style="animation-delay:${Math.min(index, 8) * 35}ms">
      <button class="public-lot-photo" type="button" data-public-detail="${lot.id}" aria-label="View ${escapeHtml(lot.name)} details"><img src="${escapeHtml(photo)}" alt="${escapeHtml(lot.name)} gemstone" loading="lazy" /><span class="public-lot-category">${escapeHtml(lot.category)}</span><span class="public-photo-arrow" aria-hidden="true">↗</span></button>
      <div class="public-lot-body">
        <div class="public-lot-title-row"><button class="public-lot-title" type="button" data-public-detail="${lot.id}">${escapeHtml(lot.name)}</button><span class="public-lot-carat">${Number(lot.carat_weight).toFixed(2)} ct</span></div>
        <p class="public-origin">${escapeHtml(lot.origin)} <span aria-hidden="true">·</span> ${escapeHtml(lot.treatment)}</p>
        <span class="certificate-badge ${certified ? "" : "badge-muted"}">${certified ? `✓ ${escapeHtml(lot.certificate_lab)} Certified` : "Certificate unavailable"}</span>
        <div class="public-lot-footer"><div class="public-high-bid"><span>Current highest bid</span><strong>${money(lot.current_bid)}</strong></div><div class="public-lot-timer"><span data-public-countdown="${lot.id}">${formatRemaining(lot.ends_at)}</span><small>${lot.extension_count ? `${lot.extension_count} extension${lot.extension_count === 1 ? "" : "s"}` : lot.anti_sniping_active ? "Extension active" : "Time left"}</small></div></div>
        <button class="button button-dark public-place-bid" type="button" data-public-detail="${lot.id}">Place Bid <span aria-hidden="true">↗</span></button>
      </div>
    </article>`;
  }).join("");
  ui.publicGrid.querySelectorAll("[data-public-detail]").forEach((button) => {
    button.addEventListener("click", () => {
      const selectedLot = publicLots.find((lot) => lot.id === Number(button.dataset.publicDetail));
      if (selectedLot) openLotDetail(selectedLot, "public");
    });
  });
}

function setLoadingStatus(node, text, isLoading = false) {
  node.textContent = text;
  node.classList.toggle("is-loading", isLoading);
  node.setAttribute("aria-busy", String(isLoading));
}

async function loadPublicLots() {
  const params = new URLSearchParams();
  if (publicCategory !== "all") params.set("category", publicCategory);
  if (document.querySelector("#certified-only").checked) params.set("certified_only", "true");
  if (document.querySelector("#ending-soon").checked) params.set("ending_soon", "true");
  const url = `/api/public/lots${params.size ? `?${params}` : ""}`;
  if (publicLotsPromise && publicLotsInFlightUrl === url) return publicLotsPromise;

  const requestId = ++publicLotsRequestId;
  const hasMatchingResults = publicLotsLoadedUrl === url && publicLots.length > 0;
  if (!hasMatchingResults) {
    setLoadingStatus(ui.publicStatus, publicLots.length ? "Loading selected auction lots…" : "Loading public auctions…", true);
  } else {
    setLoadingStatus(ui.publicStatus, `${publicLots.length} live lots · updating…`, true);
  }

  const pending = request(url).then((lots) => {
    if (requestId !== publicLotsRequestId) return;
    if (!Array.isArray(lots)) throw new Error("The public auctions response was invalid.");
    publicLots = lots;
    publicLotsLoadedUrl = url;
    renderPublicLots();
    setLoadingStatus(ui.publicStatus, `${publicLots.length} live lots · refreshed just now`);
    if (ui.detailDialog.open && detailSource === "public" && detailLot) {
      const refreshedLot = publicLots.find((lot) => lot.id === detailLot.id);
      if (refreshedLot) updateLotDetail(refreshedLot, "public");
    }
  }).catch((error) => {
    if (requestId !== publicLotsRequestId) return;
    if (!publicLots.length) renderPublicLots();
    setLoadingStatus(ui.publicStatus, publicLots.length
      ? `Refresh failed; showing the last successful results. ${error.message}`
      : error.message);
  }).finally(() => {
    if (publicLotsPromise === pending) {
      publicLotsPromise = null;
      publicLotsInFlightUrl = "";
    }
  });
  publicLotsPromise = pending;
  publicLotsInFlightUrl = url;
  return pending;
}

function updateLotDetail(lot, source) {
  detailLot = lot;
  detailSource = source;
  document.querySelector("#detail-photo").src = lot.image_url || DEFAULT_IMAGE;
  document.querySelector("#detail-photo").alt = `${lot.name} gemstone`;
  document.querySelector("#detail-category").textContent = lot.category || "Gemstone";
  document.querySelector("#detail-market-label").textContent = source === "public" ? "PUBLIC AUCTION" : `PRIVATE CHANNEL · ${activeChannel?.name || ""}`;
  document.querySelector("#lot-detail-title").textContent = lot.name;
  document.querySelector("#detail-origin").textContent = lot.origin;
  document.querySelector("#detail-carat").textContent = `${Number(lot.carat_weight).toFixed(2)} ct`;
  document.querySelector("#detail-treatment").textContent = lot.treatment;
  document.querySelector("#detail-certificate").textContent = lot.is_certified === false || !lot.certificate_lab || !lot.certificate_number
    ? "No certificate recorded"
    : `${lot.certificate_lab} · ${lot.certificate_number}`;
  document.querySelector("#detail-current-bid").textContent = money(lot.current_bid);
  document.querySelector("#detail-countdown").textContent = formatRemaining(lot.ends_at);
  document.querySelector("#detail-anti-sniping").textContent = lot.anti_sniping_active
    ? "Anti-sniping active · a new bid extends the closing time."
    : `Bids in the final ${lot.anti_sniping_seconds || 120} seconds extend the closing time.`;
  document.querySelector("#detail-bid-count").textContent = `${lot.open_bid_count || 0} open${source === "channel" ? ` · ${lot.sealed_bid_count || 0} sealed` : ""}`;
  document.querySelector("#detail-bid-history").innerHTML = (lot.open_history || []).map((bid) => `<li><span>${escapeHtml(bid.bidder)}</span><strong>${money(bid.amount)}</strong><time>${bid.created_at ? new Date(bid.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : ""}</time></li>`).join("") || "<li><span>No bids yet</span></li>";
  const publicForm = document.querySelector("#detail-bid-form");
  const channelAction = document.querySelector("#detail-channel-action");
  const quickBids = document.querySelector("#detail-quick-bids");
  publicForm.classList.toggle("is-hidden", source !== "public");
  channelAction.classList.toggle("is-hidden", source !== "channel");
  quickBids.classList.toggle("is-hidden", source !== "public");
  const minimum = Number(lot.current_bid) + 1;
  document.querySelector("#detail-minimum").textContent = `Minimum ${money(minimum)}`;
  const amountInput = document.querySelector("#detail-bid-amount");
  const displayedMinimum = displayCurrency === "LKR" ? minimum * LKR_PER_USD : minimum;
  amountInput.min = String(displayedMinimum);
  amountInput.step = displayCurrency === "LKR" ? "1" : "0.01";
  if (source === "public" && (!amountInput.value || Number(amountInput.value) < displayedMinimum)) amountInput.value = String(displayedMinimum);
  const increments = Array.isArray(lot.quick_increments) && lot.quick_increments.length ? lot.quick_increments : [50, 100, 250];
  quickBids.innerHTML = source === "public" ? `<span>Quick add</span>${increments.map((increment) => `<button type="button" data-quick-bid="${Number(increment)}">+${money(Number(increment))}</button>`).join("")}` : "";
  quickBids.querySelectorAll("[data-quick-bid]").forEach((button) => button.addEventListener("click", () => {
    const amount = Number(lot.current_bid) + Number(button.dataset.quickBid);
    amountInput.value = String(displayCurrency === "LKR" ? amount * LKR_PER_USD : amount);
  }));
  document.querySelector("#detail-bid-form > div > span").textContent = displayCurrency === "USD" ? "$" : "LKR";
  document.querySelector("#detail-bid-submit").disabled = new Date(lot.ends_at).getTime() <= serverNow();
  document.querySelector("#watchlist-toggle").classList.toggle("is-hidden", source !== "public");
  document.querySelector("#lot-inquiry-open").classList.toggle("is-hidden", source !== "public");
  document.querySelector("#lot-flag-open").classList.toggle("is-hidden", source !== "channel");
  message(document.querySelector("#detail-bid-message"), "");
}

function openLotDetail(lot, source) {
  updateLotDetail(lot, source);
  if (!ui.detailDialog.open) ui.detailDialog.showModal();
  loadLotAudit(lot, source);
  if (source === "public" && verified()) loadWatchlistStatus(lot.id);
  document.querySelector("#lot-inquiry-open").classList.toggle("is-hidden", source !== "public");
  document.querySelector("#lot-flag-open").classList.toggle("is-hidden", source !== "channel");
}

async function loadLotAudit(lot, source) {
  const log = document.querySelector("#detail-audit-log");
  const count = document.querySelector("#audit-extension-count");
  log.setAttribute("aria-busy", "true");
  log.innerHTML = '<li class="is-loading">Loading immutable audit…</li>';
  try {
    const path = source === "public"
      ? `/api/public/lots/${lot.id}/audit`
      : `/api/channels/${activeChannel.id}/lots/${lot.id}/audit`;
    const records = await request(path);
    count.textContent = `${lot.extension_count || records.filter((row) => row.kind === "extension").length} extensions`;
    log.innerHTML = records.map((row) => row.kind === "extension"
      ? `<li><span>Close extended by ${row.extension_seconds}s</span><time>${new Date(row.created_at).toLocaleString()}</time></li>`
      : `<li><span>${row.mode === "sealed" ? "Sealed bid recorded" : `Open bid · ${row.amount == null ? "private amount" : money(row.amount)}`}</span><time>${new Date(row.created_at).toLocaleString()}</time></li>`).join("") || "<li>No audit entries yet.</li>";
  } catch (error) {
    log.innerHTML = `<li>${escapeHtml(error.message)}</li>`;
  } finally {
    log.setAttribute("aria-busy", "false");
  }
}

async function loadWatchlistStatus(lotId) {
  try {
    const state = await request(`/api/public/lots/${lotId}/watchlist`);
    const button = document.querySelector("#watchlist-toggle");
    button.dataset.watching = String(state.watching);
    button.textContent = state.watching ? "★ Remove from watchlist" : "☆ Add to watchlist";
  } catch { /* Watchlist remains available after sign-in. */ }
}

function notificationCard(row) {
  const data = row.data || {};
  const unreadClass = row.read ? "" : " is-unread";
  let action = "";
  if (row.kind === "outbid") action = `<button type="button" class="notification-action" data-counter-bid="${row.id}">Counter bid</button>`;
  else if (row.kind === "channel_announcement") action = `<button type="button" class="notification-action" data-open-announcement="${data.channel_id}:${data.announcement_id}">View announcement</button>`;
  else if (row.kind === "won_lot") action = `<span class="notification-action-label">Payment due ${data.payment_deadline ? new Date(data.payment_deadline).toLocaleString() : "within 24 hours"}</span>`;
  else if (row.kind === "join_request") action = `<button type="button" class="notification-action" data-review-channel="${data.channel_id}">Review request</button>`;
  else if (row.kind === "channel_approved") action = `<button type="button" class="notification-action" data-open-channel="${data.channel_id}">Open channel</button>`;
  else if (row.role === "channel_owner" && ["lot_live", "first_bid", "high_bid", "sealed_bid_received", "closing_10m", "closing_1m", "extension", "sealed_round_closed", "sold", "unsold"].includes(row.kind)) action = `<button type="button" class="notification-action" data-copy-summary="${row.id}">Copy WhatsApp summary</button>`;
  else if (row.kind === "gem_inquiry") action = data.scope === "channel"
    ? `<button type="button" class="notification-action" data-open-channel-lot="${data.channel_id}:${data.lot_id}">View private lot</button>`
    : `<button type="button" class="notification-action" data-open-public-lot="${data.lot_id}">View lot</button>`;
  const clock = row.created_at ? new Date(row.created_at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
  return `<article class="notification-card${unreadClass}" data-notification-id="${row.id}"><span class="notification-kind-mark" aria-hidden="true">${row.kind === "outbid" ? "↗" : row.kind === "won_lot" || row.kind === "sold" ? "✦" : row.kind === "join_request" ? "＋" : "•"}</span><div class="notification-copy"><div class="notification-card-heading"><strong>${escapeHtml(row.title)}</strong><time>${escapeHtml(clock)}</time></div><p>${escapeHtml(row.message)}</p>${action ? `<div class="notification-card-actions">${action}</div>` : ""}</div><button class="notification-read" type="button" data-mark-read="${row.id}" aria-label="Mark notification read">${row.read ? "✓" : "○"}</button></article>`;
}

async function loadNotifications() {
  const status = document.querySelector("#notification-state");
  if (!verified()) {
    setLoadingStatus(status, "Verify your email to receive personalized auction alerts.");
    ui.notificationsList.innerHTML = "";
    return;
  }
  setLoadingStatus(status, "Loading notifications…", true);
  try {
    const params = new URLSearchParams({ role: notificationRole });
    if (unreadOnly) params.set("unread_only", "true");
    const result = await request(`/api/notifications?${params}`);
    notificationRows = result.notifications;
    setLoadingStatus(status, notificationRows.length ? `${notificationRows.length} ${unreadOnly ? "unread " : ""}alerts` : unreadOnly ? "You are all caught up." : "No alerts in this role yet.");
    ui.notificationsList.innerHTML = notificationRows.map(notificationCard).join("");
    const counts = result.unread_by_role || {};
    document.querySelector("#unread-badge").textContent = result.unread_count > 99 ? "99+" : result.unread_count;
    document.querySelector("#unread-badge").classList.toggle("is-hidden", !result.unread_count);
    document.querySelectorAll("[data-role-unread]").forEach((node) => { node.textContent = counts[node.dataset.roleUnread] || 0; });
    bindNotificationActions();
  } catch (error) {
    setLoadingStatus(status, error.message);
  }
}

function bindNotificationActions() {
  ui.notificationsList.querySelectorAll("[data-mark-read]").forEach((button) => button.addEventListener("click", async (event) => {
    event.stopPropagation();
    await markNotificationRead(Number(button.dataset.markRead));
  }));
  ui.notificationsList.querySelectorAll("[data-counter-bid]").forEach((button) => button.addEventListener("click", async () => {
    const notification = notificationRows.find((row) => row.id === Number(button.dataset.counterBid));
    if (notification) await oneTapCounterBid(notification);
  }));
  ui.notificationsList.querySelectorAll("[data-review-channel]").forEach((button) => button.addEventListener("click", async () => {
    setView("private");
    await loadChannels(Number(button.dataset.reviewChannel));
    ui.requestsDialog.showModal();
  }));
  ui.notificationsList.querySelectorAll("[data-open-channel]").forEach((button) => button.addEventListener("click", async () => {
    setView("private");
    await loadChannels(Number(button.dataset.openChannel));
  }));
  ui.notificationsList.querySelectorAll("[data-open-announcement]").forEach((button) => button.addEventListener("click", async () => {
    const [channelId, announcementId] = button.dataset.openAnnouncement.split(":").map(Number);
    try {
      await openChannelAnnouncement(channelId, announcementId);
      ui.notificationDialog.close();
    } catch (error) {
      setLoadingStatus(document.querySelector("#notification-state"), error.message);
    }
  }));
  ui.notificationsList.querySelectorAll("[data-copy-summary]").forEach((button) => button.addEventListener("click", () => copyOwnerSummary(Number(button.dataset.copySummary))));
  ui.notificationsList.querySelectorAll("[data-open-public-lot]").forEach((button) => button.addEventListener("click", async () => {
    const lot = await request(`/api/public/lots/${button.dataset.openPublicLot}`);
    setView("public");
    openLotDetail(lot, "public");
  }));
  ui.notificationsList.querySelectorAll("[data-open-channel-lot]").forEach((button) => button.addEventListener("click", async () => {
    const [channelId, lotId] = button.dataset.openChannelLot.split(":").map(Number);
    setView("private");
    await loadChannels(channelId);
    const lot = lots.find((item) => item.id === lotId);
    if (lot) openLotDetail(lot, "channel");
  }));
}

async function markNotificationRead(id) {
  try {
    await request(`/api/notifications/${id}`, { method: "PATCH", body: JSON.stringify({ read: true }) });
    await loadNotifications();
  } catch (error) { setLoadingStatus(document.querySelector("#notification-state"), error.message); }
}

async function oneTapCounterBid(row) {
  const data = row.data || {};
  if (!verified()) return openAuth();
  try {
    if (data.scope === "channel") {
      setView("private");
      await loadChannels(data.channel_id);
      const lot = lots.find((item) => item.id === Number(data.lot_id));
      if (!lot) throw new Error("This lot is no longer available in your channel.");
      bidModes.set(lot.id, "open");
      await submitBid(lot.id, "quick", Math.max(50, Math.ceil(lot.current_bid * 0.02)));
    } else {
      const lot = await request(`/api/public/lots/${data.lot_id}`);
      setView("public");
      const amount = lot.current_bid + Math.max(50, Math.ceil(lot.current_bid * 0.02));
      await request(`/api/public/lots/${lot.id}/bids`, { method: "POST", body: JSON.stringify({ amount, mode: "open", idempotency_key: crypto.randomUUID() }) });
      await loadPublicLots();
      showToast({ title: "Counter-bid placed", message: `${lot.name} · ${money(amount)}`, kind: "bid_placed" });
    }
    await markNotificationRead(row.id);
  } catch (error) {
    showToast({ title: "Counter-bid not placed", message: error.message, kind: "error" });
  }
}

async function copyOwnerSummary(notificationId) {
  const row = notificationRows.find((item) => item.id === notificationId);
  if (!row) return;
  const data = row.data || {};
  const text = `Facet auction update: ${row.title}\n${data.lot_name || "Channel lot"}\nCurrent bid: ${data.current_bid ? money(data.current_bid) : "See live room"}\n${data.ends_at ? `Ends: ${new Date(data.ends_at).toLocaleString()}\n` : ""}${location.href}`;
  try {
    await navigator.clipboard.writeText(text);
    showToast({ title: "WhatsApp summary copied", message: "Paste the live room summary into your channel chat.", kind: "copied" });
  } catch { window.prompt("Copy the WhatsApp summary", text); }
}

function announcementWhatsAppText(title, announcementMessage, category, channelName) {
  return `Facet · ${channelName}\n${category}\n${title}\n\n${announcementMessage}`;
}

async function copyAnnouncementText(text, feedback = ui.announcementFormMessage) {
  try {
    await navigator.clipboard.writeText(text);
    message(feedback, "Announcement copied. Paste it into your WhatsApp group.", true);
  } catch {
    window.prompt("Copy this announcement for WhatsApp", text);
    message(feedback, "Copy dialog opened for your WhatsApp update.", true);
  }
}

function quietHoursActive() {
  const start = notificationPreferences.quiet_start;
  const end = notificationPreferences.quiet_end;
  if (!start || !end) return false;
  let now;
  try { now = new Intl.DateTimeFormat("en-GB", { timeZone: notificationPreferences.timezone_name || "Asia/Colombo", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date()); }
  catch { now = new Date().toTimeString().slice(0, 5); }
  return start <= end ? now >= start && now < end : now >= start || now < end;
}

function playNotificationSound() {
  if (!notificationPreferences.sound_enabled || quietHoursActive()) return;
  try {
    const context = new AudioContext();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.frequency.value = 660;
    gain.gain.value = 0.045;
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.12);
    oscillator.onended = () => context.close();
  } catch { /* Sound is an optional enhancement. */ }
}

function showToast(item) {
  if (!notificationPreferences.toast_enabled || quietHoursActive()) return;
  if (item.role === "channel_owner" && !notificationPreferences.channel_enabled) return;
  const container = document.querySelector("#live-toasts");
  const toast = document.createElement("article");
  toast.className = "live-toast";
  const roleLabel = { buyer: "BUYER", seller: "SELLER", channel_owner: "CHANNEL OWNER" }[item.role] || "AUCTION";
  const counterAction = item.kind === "outbid" ? `<button type="button" class="toast-counter-bid">Counter bid</button>` : "";
  const announcementAction = item.kind === "channel_announcement" ? `<button type="button" class="toast-announcement">View announcement</button>` : "";
  toast.innerHTML = `<span class="toast-role-label">${roleLabel}</span><strong>${escapeHtml(item.title || "Auction update")}</strong><p>${escapeHtml(item.message || "")}</p>${counterAction}${announcementAction}<button type="button" class="toast-dismiss" aria-label="Dismiss alert">×</button>`;
  toast.querySelector(".toast-dismiss").addEventListener("click", () => toast.remove());
  toast.querySelector(".toast-counter-bid")?.addEventListener("click", () => oneTapCounterBid({ id: item.id, data: item.data || item }));
  toast.querySelector(".toast-announcement")?.addEventListener("click", async () => {
    try { await openChannelAnnouncement(item.data.channel_id, item.data.announcement_id); }
    catch (error) { showToast({ title: "Announcement unavailable", message: error.message, kind: "error" }); }
    toast.remove();
  });
  container.prepend(toast);
  playNotificationSound();
  window.setTimeout(() => toast.remove(), 7500);
}

function handleLiveEvent(event) {
  if (event.server_time) syncServerClock(event.server_time);
  if (event.type === "heartbeat") {
    liveEventCursor = Math.max(liveEventCursor, event.last_id || 0);
    localStorage.setItem(EVENT_CURSOR_KEY, String(liveEventCursor));
    return;
  }
  if (event.id) {
    liveEventCursor = Math.max(liveEventCursor, event.id);
    localStorage.setItem(EVENT_CURSOR_KEY, String(liveEventCursor));
  }
  if (event.type === "notification") {
    showToast(event.data);
    if (event.data?.role === "seller") window.refreshSellerNotifications?.();
    if (event.data?.role === "buyer") {
      window.refreshBuyerAlerts?.();
      window.refreshBuyerWorkspace?.();
    }
    if (ui.notificationDialog.open) loadNotifications();
    else refreshUnreadBadge();
  } else if (event.type === "announcement_created" && event.topic?.startsWith("channel:")) {
    const channelId = Number(event.topic.slice("channel:".length));
    if (activeChannel?.id === channelId) loadChannelAnnouncements(channelId);
  } else if (event.type === "bid_placed" && event.topic?.startsWith("public:lot:")) {
    const lotId = event.data.lot_id;
    request(`/api/public/lots/${lotId}`).then((lot) => {
      const index = publicLots.findIndex((entry) => entry.id === lot.id);
      if (index >= 0) publicLots[index] = lot;
      if (currentView === "public") renderPublicLots();
      if (ui.detailDialog.open && detailSource === "public" && detailLot?.id === lot.id) updateLotDetail(lot, "public");
      window.refreshSellerLots?.();
      window.refreshBuyerWorkspace?.();
    }).catch(() => {});
  } else if (event.type === "bid_placed" && event.topic?.startsWith("channel:")) {
    if (currentView === "private" && event.topic === `channel:${activeChannel?.id}`) loadRoom();
    if (currentView === "seller") window.refreshSellerLots?.();
    window.refreshBuyerWorkspace?.();
  }
}

async function refreshUnreadBadge() {
  if (!verified()) return;
  try {
    const data = await request("/api/notifications?limit=1");
    const badge = document.querySelector("#unread-badge");
    badge.textContent = data.unread_count > 99 ? "99+" : data.unread_count;
    badge.classList.toggle("is-hidden", !data.unread_count);
    document.querySelectorAll("[data-role-unread]").forEach((node) => { node.textContent = data.unread_by_role?.[node.dataset.roleUnread] || 0; });
  } catch { /* The inbox will show the API error when opened. */ }
}

function connectLiveFeed(force = false) {
  if (!API_BASE) {
    liveSocket = null;
    liveConnected = false;
    return;
  }
  const signedIn = verified();
  if (!force && liveSocket && liveSocketAuthenticated === signedIn) return;
  liveSocket?.close();
  liveSocket = null;
  const token = signedIn ? localStorage.getItem(TOKEN_KEY) : "";
  const topics = (signedIn ? ["public", "notifications", ...channels.map((channel) => `channel:${channel.id}`)] : ["public"]).join(",");
  const socketUrl = `${API_BASE.replace(/^http:/, "ws:")}/ws/live?token=${encodeURIComponent(token)}&topics=${encodeURIComponent(topics)}&after=${liveEventCursor}`;
  try {
    const socket = new WebSocket(socketUrl);
    liveSocket = socket;
    liveSocketAuthenticated = signedIn;
    socket.addEventListener("open", () => { liveConnected = true; syncServerClock(); });
    socket.addEventListener("message", (messageEvent) => {
      try { handleLiveEvent(JSON.parse(messageEvent.data)); } catch { /* Ignore malformed event frames. */ }
    });
    socket.addEventListener("close", () => {
      if (liveSocket === socket) liveSocket = null;
      liveConnected = false;
    });
    socket.addEventListener("error", () => { liveConnected = false; socket.close(); });
  } catch { liveConnected = false; liveSocket = null; }
}

window.primeSellerRealtime = async () => {
  if (!verified()) return;
  channels = await request("/api/channels");
  connectLiveFeed(true);
};
window.primeBuyerRealtime = window.primeSellerRealtime;

async function pollLiveFallback() {
  if (!verified() || liveConnected || document.visibilityState === "hidden") return;
  try {
    const result = await request(`/api/live/events?after_id=${liveEventCursor}`);
    await syncServerClock(result.server_time);
    result.events.forEach(handleLiveEvent);
    liveEventCursor = Math.max(liveEventCursor, result.last_id || 0);
    localStorage.setItem(EVENT_CURSOR_KEY, String(liveEventCursor));
  } catch { /* Existing room/catalog polling remains the final fallback. */ }
}

async function loadNotificationPreferences() {
  if (!verified()) return;
  try {
    notificationPreferences = await request("/api/notifications/preferences");
    const form = document.querySelector("#notification-preferences-form");
    for (const key of ["sound_enabled", "toast_enabled", "channel_enabled"]) form.elements[key].checked = Boolean(notificationPreferences[key]);
    form.elements.quiet_start.value = notificationPreferences.quiet_start || "";
    form.elements.quiet_end.value = notificationPreferences.quiet_end || "";
  } catch (error) { message(document.querySelector("#notification-preferences-message"), error.message); }
}

async function loadMemberRequests() {
  const button = document.querySelector("#member-approvals-open");
  if (!activeChannel?.is_owner || !verified()) {
    button.classList.add("is-hidden");
    return;
  }
  try {
    const requests = await request(`/api/channels/${activeChannel.id}/member-requests`);
    button.classList.toggle("is-hidden", !activeChannel.is_owner);
    document.querySelector("#member-request-count").textContent = requests.length;
    ui.requestsList.innerHTML = requests.length ? requests.map((member) => `<article class="member-request" data-request-id="${member.membership_id}"><div><strong>${escapeHtml(member.business_name || member.full_name)}</strong><span>${escapeHtml(member.full_name)} · ${escapeHtml(member.phone_number || "")}</span></div><div class="request-actions"><button type="button" data-decision="approved">Approve</button><button type="button" data-decision="rejected">Decline</button></div></article>`).join("") : "<p class=\"requests-empty\">No pending requests.</p>";
    ui.requestsList.querySelectorAll("[data-decision]").forEach((action) => {
      action.addEventListener("click", () => decideMemberRequest(Number(action.closest("[data-request-id]").dataset.requestId), action.dataset.decision));
    });
  } catch (error) {
    message(document.querySelector("#requests-message"), error.message);
  }
}

async function decideMemberRequest(membershipId, decision) {
  try {
    const result = await request(`/api/channels/${activeChannel.id}/member-requests/${membershipId}`, { method: "POST", body: JSON.stringify({ decision }) });
    message(document.querySelector("#requests-message"), result.message, true);
    await loadMemberRequests();
    await loadChannels(activeChannel.id);
  } catch (error) {
    message(document.querySelector("#requests-message"), error.message);
  }
}

function setView(view) {
  if (!["public", "private", "buyer", "seller"].includes(view)) view = "buyer";
  const dashboardPath = "/dashboard";
  const isDashboardRoute = location.pathname === dashboardPath;
  if (view === "public" && isDashboardRoute) {
    location.assign("/");
    return;
  }
  if (view !== "public" && !isDashboardRoute) {
    location.assign(`${dashboardPath}?view=${encodeURIComponent(view)}`);
    return;
  }

  const authWall = document.querySelector("#dashboard-auth-wall");
  if (view !== "public" && !verified()) {
    currentView = "public";
    document.querySelector("#public-market").classList.add("is-hidden");
    document.querySelector("#channel-hub").classList.add("is-hidden");
    document.querySelector("#buyer-workspace").classList.add("is-hidden");
    document.querySelector("#seller-workspace").classList.add("is-hidden");
    authWall.classList.remove("is-hidden");
    openAuth();
    return;
  }

  authWall.classList.add("is-hidden");
  currentView = view;
  const params = new URLSearchParams(location.search);
  if (view !== "private") {
    params.delete("channel");
    params.delete("invite");
    params.delete("lot");
  }
  if (view === "public") {
    params.delete("view");
    history.replaceState(null, "", `${location.pathname}${params.size ? `?${params}` : ""}`);
  } else {
    params.set("view", view);
    history.replaceState(null, "", `${location.pathname}?${params}`);
  }
  document.querySelector("#public-market").classList.toggle("is-hidden", view !== "public");
  document.querySelector("#channel-hub").classList.toggle("is-hidden", view !== "private");
  document.querySelector("#buyer-workspace").classList.toggle("is-hidden", view !== "buyer");
  document.querySelector("#seller-workspace").classList.toggle("is-hidden", view !== "seller");
  document.querySelectorAll("[data-view]").forEach((button) => button.classList.toggle("is-active", button.dataset.view === view));
  if (view === "public") loadPublicLots();
  else if (view === "private") {
    loadChannels().catch((error) => message(ui.feedback, error.message));
    if (pendingInvite && !verified()) openAuth();
  } else if (view === "seller") {
    window.loadSellerWorkspace?.();
  } else if (view === "buyer") {
    window.loadBuyerWorkspace?.();
  }
}

async function submitPublicBid(event) {
  event.preventDefault();
  if (!verified()) {
    ui.detailDialog.close();
    openAuth();
    return;
  }
  if (!detailLot || detailSource !== "public") return;
  const amount = displayToUsd(Number(document.querySelector("#detail-bid-amount").value));
  const submit = document.querySelector("#detail-bid-submit");
  if (submit.disabled) return;
  submit.disabled = true;
  try {
    const result = await request(`/api/public/lots/${detailLot.id}/bids`, {
      method: "POST",
      body: JSON.stringify({ amount, mode: "open", idempotency_key: getIdempotencyKey(`public:${detailLot.id}`, amount, "open") })
    });
    const index = publicLots.findIndex((lot) => lot.id === result.lot.id);
    if (index >= 0) publicLots[index] = result.lot;
    await loadPublicLots();
    updateLotDetail(result.lot, "public");
    message(document.querySelector("#detail-bid-message"), result.anti_sniping_extended
      ? `Bid accepted. Closing extended by ${result.lot.anti_sniping_seconds} seconds.`
      : "Bid accepted. You are the new highest bidder.", true);
  } catch (error) {
    message(document.querySelector("#detail-bid-message"), error.message);
  } finally { submit.disabled = false; }
}

function getIdempotencyKey(scopeKey, amount, mode) {
  const key = `${scopeKey}:${mode}:${amount}`;
  if (!idempotencyKeys.has(key)) idempotencyKeys.set(key, crypto.randomUUID());
  return idempotencyKeys.get(key);
}

function message(element, text, success = false) {
  element.textContent = text;
  element.classList.toggle("is-success", success);
}

function refreshAccount() {
  const account = session();
  const signedIn = verified();
  const label = signedIn ? account.displayName || account.email || account.phone_number : "Guest access";
  document.querySelector("#session-label").textContent = label;
  document.querySelector("#account-name").textContent = label;
  document.querySelector("#account-subtitle").textContent = signedIn ? (account.licensed_dealer_badge ? "Licensed dealer" : "Registered member") : "Sign in to join a channel";
  document.querySelector("#account-avatar").textContent = (account?.displayName || account?.email || account?.phone_number || "G").trim().charAt(0).toUpperCase();
  ui.authOpen.classList.toggle("is-hidden", signedIn);
  ui.signOut.classList.toggle("is-hidden", !signedIn);
  document.querySelector("#notification-open").classList.toggle("is-hidden", !signedIn);
  if (signedIn) {
    connectLiveFeed();
    loadNotificationPreferences();
    refreshUnreadBadge();
    if (currentView === "buyer") window.loadBuyerWorkspace?.();
  } else {
    liveSocket?.close();
    liveSocket = null;
    liveConnected = false;
    if (currentView === "public") connectLiveFeed();
    if (currentView === "buyer") window.loadBuyerWorkspace?.();
  }
}

function setRegisterMode() {
  ui.signInForm.classList.add("is-hidden");
  ui.registerForm.classList.remove("is-hidden");
  document.querySelector("#auth-title").innerHTML = "Join the<br /><em>inner circle.</em>";
  document.querySelector("#auth-description").textContent = "Create an account using your email and a password.";
  message(document.querySelector("#register-message"), "");
  message(document.querySelector("#signin-message"), "");
}

function setSignInMode(email = "") {
  ui.registerForm.classList.add("is-hidden");
  ui.signInForm.classList.remove("is-hidden");
  ui.signInForm.elements.email.value = email;
  document.querySelector("#auth-title").innerHTML = "Welcome<br /><em>back.</em>";
  document.querySelector("#auth-description").textContent = "Sign in with your email and password.";
  message(document.querySelector("#signin-message"), "");
  message(document.querySelector("#register-message"), "");
}

function openAuth(mode = "signin") {
  if (mode === "register") setRegisterMode();
  else setSignInMode();
  if (!ui.authDialog.open) ui.authDialog.showModal();
}

async function finishAuthentication(result, fallbackEmail, feedback) {
  if (!result.access_token || !result.refresh_token || !result.user_id) {
    throw new Error("The server did not return a complete sign-in session.");
  }
  const email = result.email || fallbackEmail;
  localStorage.setItem(SESSION_KEY, JSON.stringify({
    user_id: result.user_id,
    email,
    phone_number: result.phone_number || "",
    displayName: result.full_name || email,
    is_verified: Boolean(result.is_verified),
    licensed_dealer_badge: Boolean(result.licensed_dealer_badge)
  }));
  localStorage.setItem(TOKEN_KEY, result.access_token);
  localStorage.setItem("facet.refreshToken", result.refresh_token);
  refreshAccount();
  message(feedback, result.message || "Signed in.", true);
  if (location.pathname === "/dashboard") {
    const requestedView = new URLSearchParams(location.search).get("view") || "buyer";
    setView(requestedView);
  }
  if (currentView === "private" || pendingInvite) await loadChannels();
  await loadPublicLots();
  window.setTimeout(() => ui.authDialog.close(), 550);
}

async function loadChannels(preferredId = activeChannel?.id) {
  const shouldShowLoader = verified() && !document.querySelector("#channel-hub").classList.contains("is-hidden");
  if (shouldShowLoader) window.showDashboardLoader("Loading private channels…");
  try {
    if (!verified()) {
      channels = [];
      activeChannel = null;
      lots = [];
      renderChannels();
      renderRoom();
      return;
    }
    channels = await request("/api/channels");
    connectLiveFeed(true);
    renderChannels();
    if (pendingInvite) {
      const code = pendingInvite;
      pendingInvite = null;
      await joinChannel(code);
      return;
    }
    const requestedChannelId = Number(new URLSearchParams(location.search).get("channel"));
    const selected = channels.find((channel) => channel.id === preferredId)
      || channels.find((channel) => channel.id === requestedChannelId)
      || channels[0]
      || null;
    if (selected) {
      await selectChannel(selected.id, false);
      const requestedLotId = Number(new URLSearchParams(location.search).get("lot"));
      if (requestedLotId) {
        document.querySelector(`[data-lot-id="${requestedLotId}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    } else {
      activeChannel = null;
      lots = [];
      announcements = [];
      renderRoom();
    }
  } finally {
    if (shouldShowLoader) window.hideDashboardLoader();
  }
}

function renderChannels() {
  if (!verified()) {
    ui.channels.innerHTML = `<p class="channel-list-empty">Verify your email to join or create private auction rooms.</p>`;
    return;
  }
  if (!channels.length) {
    ui.channels.innerHTML = `<p class="channel-list-empty">No channels yet. Create a circle or paste an invite code below.</p>`;
    return;
  }
  ui.channels.innerHTML = channels.map((channel) => `
    <button class="channel-entry ${activeChannel?.id === channel.id ? "is-active" : ""}" type="button" data-channel-id="${channel.id}" aria-current="${activeChannel?.id === channel.id ? "page" : "false"}">
      <span class="channel-glyph" aria-hidden="true">${escapeHtml(channel.name.trim().charAt(0).toUpperCase())}</span>
      <span class="channel-entry-copy"><strong>${escapeHtml(channel.name)}</strong><span>${channel.lot_count} lots · ${channel.member_count} members</span></span>
      <span class="channel-entry-count">↗</span>
    </button>`).join("");
  ui.channels.querySelectorAll("[data-channel-id]").forEach((button) => {
    button.addEventListener("click", () => selectChannel(Number(button.dataset.channelId)));
  });
}

async function selectChannel(id, updateUrl = true) {
  const channelChanged = activeChannel?.id !== id;
  const shouldShowLoader = channelChanged && verified() && !document.querySelector("#channel-hub").classList.contains("is-hidden");
  if (shouldShowLoader) window.showDashboardLoader("Loading channel workspace…");
  try {
    activeChannel = channels.find((channel) => channel.id === id) || null;
    if (!activeChannel) return;
    if (channelChanged) {
      announcements = [];
      activeRoomTab = "lots";
      setLoadingStatus(ui.announcementState, "Loading channel announcements…");
    }
    renderChannels();
    if (updateUrl) {
      const params = new URLSearchParams(location.search);
      params.set("channel", activeChannel.id);
      params.delete("invite");
      params.delete("lot");
      history.replaceState(null, "", `${location.pathname}?${params}`);
    }
    await loadRoom();
    await loadMemberRequests();
  } finally {
    if (shouldShowLoader) window.hideDashboardLoader();
  }
}

async function loadRoom() {
  if (!activeChannel || !verified()) return renderRoom();
  const channelId = activeChannel.id;
  try {
    const result = await request(`/api/channels/${channelId}/lots`);
    if (activeChannel?.id !== channelId) return;
    activeChannel = { ...activeChannel, ...result.channel };
    lots = result.lots;
    renderRoom();
  } catch (error) {
    message(ui.feedback, error.message);
  }
  await loadChannelAnnouncements(channelId);
}

async function loadChannelAnnouncements(channelId = activeChannel?.id) {
  if (!channelId || !verified()) return;
  const shouldShowLoader = !document.querySelector("#channel-hub").classList.contains("is-hidden");
  if (shouldShowLoader) window.showDashboardLoader("Loading channel announcements…");
  setLoadingStatus(ui.announcementState, "Loading channel announcements…");
  try {
    const result = await request(`/api/groups/${channelId}/announcements`);
    if (activeChannel?.id !== channelId) return;
    announcements = result.announcements;
    setLoadingStatus(ui.announcementState, announcements.length
      ? `${announcements.length} saved announcement${announcements.length === 1 ? "" : "s"}`
      : "No announcements have been posted to this channel yet.");
    renderAnnouncements();
  } catch (error) {
    if (activeChannel?.id !== channelId) return;
    announcements = [];
    setLoadingStatus(ui.announcementState, `Announcements could not be loaded: ${error.message}`);
    renderAnnouncements();
  } finally {
    if (shouldShowLoader) window.hideDashboardLoader();
  }
}

async function openChannelAnnouncement(channelId, announcementId) {
  if (!verified()) return openAuth();
  setView("private");
  await loadChannels(channelId);
  if (!activeChannel || activeChannel.id !== channelId) {
    throw new Error("This announcement is no longer available to your approved channel membership.");
  }
  setRoomTab("announcements");
  document.querySelector(`[data-announcement-id="${announcementId}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
}

function inviteUrl(channel = activeChannel) {
  if (!channel) return "";
  const url = new URL(location.href);
  url.search = "";
  url.searchParams.set("invite", channel.invite_code);
  return url.toString();
}

function formatRemaining(endsAt) {
  const remaining = Math.max(0, new Date(endsAt).getTime() - serverNow());
  const days = Math.floor(remaining / 86400000);
  const hours = Math.floor((remaining % 86400000) / 3600000);
  const minutes = Math.floor((remaining % 3600000) / 60000);
  const seconds = Math.floor((remaining % 60000) / 1000);
  return days ? `${days}d ${String(hours).padStart(2, "0")}h` : `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function lotCard(lot, index) {
  const mode = bidModes.get(lot.id) || "open";
  const floor = mode === "open" ? lot.current_bid : lot.starting_bid;
  const increments = lot.quick_increments?.length ? lot.quick_increments : [50, 100, 250];
  const ended = new Date(lot.ends_at).getTime() <= serverNow();
  const remainingSeconds = (new Date(lot.ends_at).getTime() - serverNow()) / 1000;
  const snipingActive = lot.anti_sniping_active || (remainingSeconds > 0 && remainingSeconds <= lot.anti_sniping_seconds);
  const photo = lot.image_url || DEFAULT_IMAGE;
  const sealedSummary = lot.sealed_bid_count
    ? `${lot.sealed_bid_count} sealed offer${lot.sealed_bid_count === 1 ? "" : "s"}${lot.your_sealed_bid_count ? ` · ${lot.your_sealed_bid_count} from you` : ""}. Amounts stay private.`
    : "No sealed offers yet. Only you can see your amount after submitting.";
  const history = lot.open_history?.length
    ? `<details class="lot-history"><summary>${lot.open_bid_count} open bids · View history</summary><ol>${lot.open_history.map((bid) => `<li><span>${escapeHtml(bid.bidder)}</span><strong>${money(bid.amount)}</strong><time>${bid.created_at ? new Date(bid.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : ""}</time></li>`).join("")}</ol></details>`
    : `<details class="lot-history"><summary>${lot.open_bid_count} open bids · View history</summary><p class="sealed-note">No open bids have been placed yet.</p></details>`;
  return `<article class="lot-card" data-lot-id="${lot.id}" style="animation-delay:${Math.min(index, 6) * 35}ms">
    <div class="lot-photo"><img src="${escapeHtml(photo)}" alt="${escapeHtml(lot.name)} gemstone" loading="lazy" /><span class="lot-live ${ended ? "closed" : ""}">${ended ? "Closed" : "Live lot"}</span><span class="lot-position">${String(index + 1).padStart(2, "0")} / ${lots.length}</span></div>
    <div class="lot-body">
      <div class="lot-title-row"><button class="channel-lot-title" type="button" data-detail-channel="${lot.id}">${escapeHtml(lot.name)}</button><span class="lot-carat">${Number(lot.carat_weight).toFixed(2)} ct</span></div>
      <p class="lot-origin">${escapeHtml(lot.origin)}</p>
      <dl class="lot-specs"><div><dt>Treatment</dt><dd>${escapeHtml(lot.treatment)}</dd></div><div><dt>Lab certificate</dt><dd>${escapeHtml(lot.certificate_lab)} · ${escapeHtml(lot.certificate_number)}</dd></div></dl>
      <div class="lot-bidline"><div><span>${mode === "open" ? "Current open bid" : "Starting bid"}</span><strong>${money(mode === "open" ? lot.current_bid : lot.starting_bid)}</strong></div><div class="lot-timer"><span>Auction closes</span><strong data-countdown="${lot.id}">${formatRemaining(lot.ends_at)}</strong></div></div>
      <p class="snipe-indicator ${snipingActive ? "is-active" : ""}" data-snipe="${lot.id}">${snipingActive ? "Anti-sniping active · closing bids extend the clock" : `Bids in final ${lot.anti_sniping_seconds}s extend by ${lot.anti_sniping_seconds}s`} · extended ${lot.extension_count || 0}×</p>
      <div class="bidding-controls" data-bid-controls="${lot.id}">
        <span class="mode-label">Choose your bid format</span>
        <div class="mode-control"><button type="button" data-mode="open" aria-pressed="${mode === "open"}">Open bid</button><button type="button" data-mode="sealed" aria-pressed="${mode === "sealed"}">Sealed bid</button></div>
        <p class="mode-explainer">${mode === "open" ? "Visible to this private group and updates the live high bid." : "Private offer. Other members see only that a sealed bid was placed."}</p>
        ${ended ? `<p class="sealed-note">This lot has closed and no longer accepts bids.</p>` : `<div class="quick-bids">${increments.slice(0, 3).map((increment) => `<button class="quick-bid" type="button" data-increment="${Number(increment)}">+${money(Number(increment)).replace("$", "$")}</button>`).join("")}</div>
        <form class="custom-bid-form"><span class="currency">${displayCurrency === "USD" ? "$" : "LKR"}</span><input name="amount" type="number" min="${Number(displayCurrency === "LKR" ? floor * LKR_PER_USD : floor) + (displayCurrency === "LKR" ? 1 : 0.01)}" step="${displayCurrency === "LKR" ? "1" : "0.01"}" placeholder="Custom amount" aria-label="Custom bid amount in ${displayCurrency}" required /><button type="submit">Place ${mode}</button></form>`}
      </div>
      <div class="lot-action-row"><button type="button" class="whatsapp-lot" data-share-lot="${lot.id}">◉ Share lot to WhatsApp</button><span class="bid-count-label">${lot.open_bid_count} open · ${lot.sealed_bid_count} sealed · ${lot.extension_count || 0} extensions</span></div>
      ${mode === "sealed" ? `<p class="sealed-note">${escapeHtml(sealedSummary)}</p>` : history}
    </div>
  </article>`;
}

function setRoomTab(tab) {
  activeRoomTab = tab;
  document.querySelectorAll("[data-room-tab]").forEach((button) => {
    const selected = button.dataset.roomTab === tab;
    button.classList.toggle("is-active", selected);
    button.setAttribute("aria-selected", String(selected));
  });
  ui.lotsView.classList.toggle("is-hidden", tab !== "lots");
  ui.announcementsView.classList.toggle("is-hidden", tab !== "announcements");
}

function renderAnnouncements() {
  ui.announcementCount.textContent = announcements.length;
  const pinned = announcements.find((announcement) => announcement.is_pinned);
  ui.announcementBanner.classList.toggle("is-hidden", !pinned);
  ui.announcementBanner.innerHTML = pinned
    ? `<span class="pinned-announcement-label">PINNED · ${escapeHtml(pinned.category)}</span><strong>${escapeHtml(pinned.title)}</strong><p>${escapeHtml(pinned.message)}</p><button type="button" class="text-button" data-view-pinned-announcement>Open announcements <span aria-hidden="true">↗</span></button>`
    : "";
  ui.announcementForm.classList.toggle("is-hidden", !activeChannel?.can_announce);
  ui.announcementsList.innerHTML = announcements.length
    ? announcements.map((announcement) => {
      const createdAt = announcement.created_at ? new Date(announcement.created_at).toLocaleString([], { month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
      return `<article class="channel-announcement-card${announcement.is_pinned ? " is-pinned" : ""}" data-announcement-id="${announcement.id}">
        <div class="channel-announcement-meta"><span>${escapeHtml(announcement.category)}</span>${announcement.is_pinned ? '<span class="announcement-pin-badge">Pinned</span>' : ""}<time>${escapeHtml(createdAt)}</time></div>
        <h4>${escapeHtml(announcement.title)}</h4><p>${escapeHtml(announcement.message).replace(/\n/g, "<br />")}</p>
        <div class="channel-announcement-footer"><span>Posted by ${escapeHtml(announcement.created_by_name || "Group admin")}</span><button type="button" class="text-button" data-copy-channel-announcement="${announcement.id}">Copy for WhatsApp</button></div>
      </article>`;
    }).join("")
    : `<p class="announcement-empty">No announcements yet. Group notices will be saved here.</p>`;
  ui.announcementBanner.querySelector("[data-view-pinned-announcement]")?.addEventListener("click", () => setRoomTab("announcements"));
  ui.announcementsList.querySelectorAll("[data-copy-channel-announcement]").forEach((button) => {
    button.addEventListener("click", () => {
      const announcement = announcements.find((item) => item.id === Number(button.dataset.copyChannelAnnouncement));
      if (announcement) copyAnnouncementText(announcementWhatsAppText(announcement.title, announcement.message, announcement.category, activeChannel.name), ui.announcementState);
    });
  });
}

function renderRoom() {
  if (!activeChannel) {
    activeRoomTab = "lots";
    ui.roomTitle.textContent = "Welcome to Facet";
    ui.roomDescription.textContent = verified()
      ? "Create a private channel or join one with an invite code to see its lots."
      : "Sign in to create a private circle or join one with an invite code.";
    ui.roomActions.classList.add("is-hidden");
    ui.roomStats.classList.add("is-hidden");
    ui.roomTabs.classList.add("is-hidden");
    ui.announcementBanner.classList.add("is-hidden");
    ui.announcementsView.classList.add("is-hidden");
    ui.lotsView.classList.remove("is-hidden");
    ui.announcementForm.classList.add("is-hidden");
    ui.lots.innerHTML = "";
    ui.empty.classList.remove("is-hidden");
    ui.empty.querySelector(".eyebrow").textContent = "Private group bidding";
    ui.empty.querySelector("h3").textContent = verified() ? "Create or join your first channel." : "A room for your trusted circle.";
    ui.empty.querySelector("p:not(.eyebrow)").textContent = verified()
      ? "Every channel has its own member list, gem lots, and bid history."
      : "Create an account or sign in to join a private group auction.";
    const action = ui.empty.querySelector("button");
    action.innerHTML = verified() ? "Create a private channel <span aria-hidden=\"true\">↗</span>" : "Sign in to join <span aria-hidden=\"true\">↗</span>";
    action.onclick = () => verified() ? ui.createChannelDialog.showModal() : openAuth();
    return;
  }

  ui.roomTitle.textContent = activeChannel.name;
  ui.roomDescription.textContent = activeChannel.description || "A private circle for verified members and considered bids.";
  ui.roomActions.classList.remove("is-hidden");
  ui.roomStats.classList.remove("is-hidden");
  ui.roomTabs.classList.remove("is-hidden");
  setRoomTab(activeRoomTab);
  renderAnnouncements();
  document.querySelector("#member-approvals-open").classList.toggle("is-hidden", !activeChannel.is_owner);
  ui.memberCount.textContent = activeChannel.member_count ?? "—";
  ui.lotCount.textContent = lots.length;
  const drafts = new Map();
  const expandedHistory = new Set();
  ui.lots.querySelectorAll(".lot-card").forEach((card) => {
    const key = `${activeChannel.id}:${card.dataset.lotId}`;
    const input = card.querySelector(".custom-bid-form input");
    if (input?.value) drafts.set(key, input.value);
    if (card.querySelector(".lot-history")?.open) expandedHistory.add(key);
  });
  const focusedCard = document.activeElement?.closest(".lot-card");
  const focusedKey = focusedCard ? `${activeChannel.id}:${focusedCard.dataset.lotId}` : null;
  ui.lots.innerHTML = lots.map(lotCard).join("");
  ui.lots.querySelectorAll(".lot-card").forEach((card) => {
    const key = `${activeChannel.id}:${card.dataset.lotId}`;
    const input = card.querySelector(".custom-bid-form input");
    if (drafts.has(key) && input) input.value = drafts.get(key);
    const history = card.querySelector(".lot-history");
    if (history && expandedHistory.has(key)) history.open = true;
    if (input && key === focusedKey) input.focus({ preventScroll: true });
  });
  ui.empty.classList.toggle("is-hidden", lots.length > 0);
  if (!lots.length) {
    ui.empty.querySelector(".eyebrow").textContent = "Your room is ready";
    ui.empty.querySelector("h3").textContent = "No lots in this channel yet.";
    ui.empty.querySelector("p:not(.eyebrow)").textContent = "Add the first certified stone, then invite your private circle to bid.";
    const action = ui.empty.querySelector("button");
    action.innerHTML = "Add the first lot <span aria-hidden=\"true\">↗</span>";
    action.onclick = () => openLotDialog();
  }
  const link = inviteUrl();
  const shareText = `Join my private gem auction channel “${activeChannel.name}”: ${link}`;
  ui.inviteWhatsapp.href = `https://wa.me/?text=${encodeURIComponent(shareText)}`;
  ui.lots.querySelectorAll("[data-mode]").forEach((button) => {
    button.addEventListener("click", () => {
      const card = button.closest(".lot-card");
      bidModes.set(Number(card.dataset.lotId), button.dataset.mode);
      renderRoom();
    });
  });
  ui.lots.querySelectorAll("[data-increment]").forEach((button) => {
    button.addEventListener("click", () => submitBid(Number(button.closest(".lot-card").dataset.lotId), "quick", Number(button.dataset.increment)));
  });
  ui.lots.querySelectorAll(".custom-bid-form").forEach((form) => {
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const card = form.closest(".lot-card");
      submitBid(Number(card.dataset.lotId), "custom", Number(new FormData(form).get("amount")));
    });
  });
  ui.lots.querySelectorAll("[data-share-lot]").forEach((button) => {
    button.addEventListener("click", () => shareLot(Number(button.dataset.shareLot)));
  });
  ui.lots.querySelectorAll("[data-detail-channel]").forEach((button) => {
    button.addEventListener("click", () => {
      const selectedLot = lots.find((lot) => lot.id === Number(button.dataset.detailChannel));
      if (selectedLot) openLotDetail(selectedLot, "channel");
    });
  });
  updateCountdowns();
}

async function submitBid(lotId, kind, value) {
  if (!verified()) return openAuth();
  if (busyLots.has(lotId)) return;
  const lot = lots.find((item) => item.id === lotId);
  if (!lot) return;
  const mode = bidModes.get(lotId) || "open";
  const amount = kind === "quick"
    ? (mode === "open" ? lot.current_bid : lot.starting_bid) + value
    : displayToUsd(value);
  const minimum = (mode === "open" ? lot.current_bid : lot.starting_bid) + 0.01;
  if (!Number.isFinite(amount) || amount < minimum) {
    message(ui.feedback, `Enter a bid of at least ${money(minimum)}.`);
    return;
  }
  busyLots.add(lotId);
  const buttons = ui.lots.querySelectorAll(`[data-lot-id="${lotId}"] button`);
  buttons.forEach((button) => { button.disabled = true; });
  try {
    const result = await request(`/api/lots/${lotId}/bids`, {
      method: "POST",
      body: JSON.stringify({ amount, mode, idempotency_key: getIdempotencyKey(`channel:${activeChannel.id}:${lotId}`, amount, mode) })
    });
    message(ui.feedback, result.anti_sniping_extended
      ? `${result.message} Anti-sniping extended this lot by ${result.lot.anti_sniping_seconds} seconds.`
      : `${result.message} ${mode === "sealed" ? "Only you can see your sealed amount." : "The group can see this open bid."}`, true);
    await loadRoom();
  } catch (error) {
    message(ui.feedback, error.message);
    await loadRoom();
  } finally {
    busyLots.delete(lotId);
  }
}

async function shareLot(lotId) {
  const lot = lots.find((item) => item.id === lotId);
  if (!lot || !activeChannel) return;
  const url = new URL(location.href);
  url.pathname = "/dashboard";
  url.hash = "";
  url.search = "";
  url.searchParams.set("view", "private");
  url.searchParams.set("channel", activeChannel.id);
  url.searchParams.set("lot", lot.id);
  const text = `Gem lot in ${activeChannel.name}: ${lot.name} · ${Number(lot.carat_weight).toFixed(2)} ct · ${lot.origin} · ${money(lot.current_bid)} current bid\n${url}`;
  window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener,noreferrer");
  try {
    await navigator.clipboard.writeText(url.toString());
    message(ui.feedback, "WhatsApp share opened. The lot link is copied to your clipboard.", true);
  } catch {
    message(ui.feedback, "WhatsApp share opened with the lot link.", true);
  }
}

async function joinChannel(rawInvite) {
  if (!verified()) {
    pendingInvite = rawInvite;
    openAuth();
    return;
  }
  const invite = rawInvite.trim();
  let inviteCode = invite;
  try {
    const parsed = new URL(invite);
    inviteCode = parsed.searchParams.get("invite") || invite;
  } catch { /* The entered value may be a bare invite code. */ }
  try {
    const channel = await request("/api/channels/join", { method: "POST", body: JSON.stringify({ invite_code: inviteCode }) });
    ui.joinCode.value = "";
    if (channel.pending_approval) {
      message(ui.joinMessage, `Request sent for ${channel.name}. The channel owner must approve you before you can enter.`, true);
      return;
    }
    message(ui.joinMessage, `Joined ${channel.name}.`, true);
    channels = await request("/api/channels");
    if (liveSocket) {
      liveSocket.close();
      liveSocket = null;
    }
    connectLiveFeed();
    renderChannels();
    await selectChannel(channel.id);
  } catch (error) {
    message(ui.joinMessage, error.message);
  }
}

function openLotDialog() {
  if (!activeChannel) return ui.createChannelDialog.showModal();
  const ends = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const local = new Date(ends.getTime() - ends.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  ui.lotForm.elements.ends_at.value = local;
  ui.createLotDialog.showModal();
}

async function refreshRoom() {
  if (document.visibilityState === "hidden" || roomRefreshInFlight) return;
  roomRefreshInFlight = true;
  try {
    if (liveConnected) {
      await refreshUnreadBadge();
      if (ui.notificationDialog.open) await loadNotifications();
      return;
    }
    if (currentView === "public") {
      await pollLiveFallback();
      return;
    }
    if (!activeChannel) return;
    await loadRoom();
    if (activeChannel.is_owner) await loadMemberRequests();
    await pollLiveFallback();
  } finally {
    roomRefreshInFlight = false;
  }
}

function updateCountdowns() {
  publicLots.forEach((lot) => {
    const node = document.querySelector(`[data-public-countdown="${lot.id}"]`);
    if (node) node.textContent = formatRemaining(lot.ends_at);
  });
  if (detailLot && ui.detailDialog.open) {
    document.querySelector("#detail-countdown").textContent = formatRemaining(detailLot.ends_at);
  }
  document.querySelectorAll("[data-countdown]").forEach((node) => {
    const lot = lots.find((item) => item.id === Number(node.dataset.countdown));
    if (!lot) return;
    node.textContent = formatRemaining(lot.ends_at);
    const remaining = (new Date(lot.ends_at).getTime() - serverNow()) / 1000;
    const indicator = document.querySelector(`[data-snipe="${lot.id}"]`);
    if (indicator && remaining > 0 && remaining <= lot.anti_sniping_seconds) {
      indicator.classList.add("is-active");
      indicator.textContent = "Anti-sniping active · closing bids extend the clock";
    }
    const status = node.closest(".lot-card")?.querySelector(".lot-live");
    if (status && remaining <= 0) {
      status.classList.add("closed");
      status.textContent = "Closed";
    }
  });
}

ui.authOpen.addEventListener("click", () => openAuth());
document.querySelector("#dashboard-auth-open").addEventListener("click", () => openAuth());
document.querySelector("#auth-close").addEventListener("click", () => ui.authDialog.close());
ui.authDialog.addEventListener("click", (event) => { if (event.target === ui.authDialog) ui.authDialog.close(); });
document.querySelector("#existing-member").addEventListener("click", () => setSignInMode(ui.registerForm.elements.email.value.trim()));
document.querySelector("#new-membership").addEventListener("click", setRegisterMode);
ui.signInForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = ui.signInForm.querySelector("[type=submit]");
  submit.disabled = true;
  try {
    const payload = {
      email: ui.signInForm.elements.email.value.trim().toLowerCase(),
      password: ui.signInForm.elements.password.value
    };
    const result = await request("/api/auth/login", { method: "POST", body: JSON.stringify(payload) });
    await finishAuthentication(result, payload.email, document.querySelector("#signin-message"));
  } catch (error) {
    message(document.querySelector("#signin-message"), error.message);
  } finally { submit.disabled = false; }
});

ui.registerForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = ui.registerForm.querySelector("[type=submit]");
  submit.disabled = true;
  try {
    const payload = Object.fromEntries(new FormData(ui.registerForm).entries());
    for (const key of ["business_name", "ngja_license_number"]) if (!payload[key]) delete payload[key];
    const result = await request("/api/auth/register", { method: "POST", body: JSON.stringify(payload) });
    await finishAuthentication(result, payload.email, document.querySelector("#register-message"));
  } catch (error) {
    message(document.querySelector("#register-message"), error.message);
  } finally { submit.disabled = false; }
});

document.querySelector("#create-channel-open").addEventListener("click", () => verified() ? ui.createChannelDialog.showModal() : openAuth());
document.querySelector("#empty-create-lot").addEventListener("click", () => verified() ? (activeChannel ? openLotDialog() : ui.createChannelDialog.showModal()) : openAuth());
document.querySelectorAll("[data-close-dialog]").forEach((button) => {
  button.addEventListener("click", () => document.querySelector(`#${button.dataset.closeDialog}`).close());
});
document.querySelectorAll(".form-dialog").forEach((dialog) => {
  dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
});

ui.channelForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!verified()) return openAuth();
  const submit = ui.channelForm.querySelector("[type=submit]");
  submit.disabled = true;
  try {
    const payload = Object.fromEntries(new FormData(ui.channelForm).entries());
    if (!payload.description.trim()) delete payload.description;
    const channel = await request("/api/channels", { method: "POST", body: JSON.stringify(payload) });
    ui.channelForm.reset();
    ui.createChannelDialog.close();
    channels = await request("/api/channels");
    renderChannels();
    await selectChannel(channel.id);
    message(ui.feedback, `Private channel “${channel.name}” created. Invite your circle to join.`, true);
  } catch (error) {
    message(document.querySelector("#channel-form-message"), error.message);
  } finally { submit.disabled = false; }
});

document.querySelector("#announcement-copy-whatsapp").addEventListener("click", () => {
  if (!activeChannel) return;
  const form = ui.announcementForm;
  const title = form.elements.title.value.trim();
  const announcementMessage = form.elements.message.value.trim();
  if (!title || !announcementMessage) {
    return message(ui.announcementFormMessage, "Add a title and message before copying the WhatsApp update.");
  }
  copyAnnouncementText(
    announcementWhatsAppText(title, announcementMessage, form.elements.category.value, activeChannel.name),
  );
});

ui.announcementForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!activeChannel || !activeChannel.can_announce || !verified()) return;
  const channelId = activeChannel.id;
  const submit = ui.announcementForm.querySelector("[type=submit]");
  submit.disabled = true;
  message(ui.announcementFormMessage, "Publishing announcement…");
  try {
    const form = ui.announcementForm;
    const result = await request(`/api/groups/${channelId}/announcements`, {
      method: "POST",
      body: JSON.stringify({
        title: form.elements.title.value.trim(),
        message: form.elements.message.value.trim(),
        category: form.elements.category.value,
        is_pinned: form.elements.is_pinned.checked,
      }),
    });
    form.reset();
    message(ui.announcementFormMessage, result.message, true);
    if (activeChannel?.id === channelId) {
      setRoomTab("announcements");
      await loadChannelAnnouncements(channelId);
    }
  } catch (error) {
    message(ui.announcementFormMessage, error.message);
  } finally {
    submit.disabled = false;
  }
});

ui.lotForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!activeChannel || !verified()) return;
  const submit = ui.lotForm.querySelector("[type=submit]");
  submit.disabled = true;
  try {
    const fields = Object.fromEntries(new FormData(ui.lotForm).entries());
    const payload = {
      ...fields,
      carat_weight: Number(fields.carat_weight),
      starting_bid: displayToUsd(Number(fields.starting_bid)),
      anti_sniping_seconds: Number(fields.anti_sniping_seconds),
      ends_at: new Date(fields.ends_at).toISOString()
    };
    if (!payload.image_url) delete payload.image_url;
    const result = await request(`/api/channels/${activeChannel.id}/lots`, { method: "POST", body: JSON.stringify(payload) });
    ui.lotForm.reset();
    ui.createLotDialog.close();
    await loadChannels(activeChannel.id);
    const params = new URLSearchParams(location.search);
    params.set("channel", activeChannel.id);
    params.set("lot", result.id);
    history.replaceState(null, "", `${location.pathname}?${params}`);
    message(ui.feedback, "Certified gem added to this private channel.", true);
  } catch (error) {
    message(document.querySelector("#lot-form-message"), error.message);
  } finally { submit.disabled = false; }
});

document.querySelector("#join-channel-button").addEventListener("click", () => {
  if (!ui.joinCode.value.trim()) return message(ui.joinMessage, "Paste an invite code or invite link first.");
  joinChannel(ui.joinCode.value);
});
ui.joinCode.addEventListener("keydown", (event) => {
  if (event.key === "Enter") { event.preventDefault(); document.querySelector("#join-channel-button").click(); }
});

ui.inviteCopy.addEventListener("click", async () => {
  const url = inviteUrl();
  if (!url) return;
  try {
    await navigator.clipboard.writeText(url);
    message(ui.feedback, "Invite link copied. Anyone holding this private link can join the channel.", true);
  } catch {
    window.prompt("Copy this private invite link", url);
  }
});

ui.signOut.addEventListener("click", () => {
  localStorage.removeItem(SESSION_KEY);
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem("facet.refreshToken");
  if (location.pathname === "/dashboard") {
    location.assign("/");
    return;
  }
  refreshAccount();
  loadChannels();
});

document.querySelectorAll("[data-view]").forEach((button) => {
  button.addEventListener("click", () => setView(button.dataset.view));
});
document.querySelectorAll("[data-room-tab]").forEach((button) => {
  button.addEventListener("click", () => setRoomTab(button.dataset.roomTab));
});
document.querySelector(".brand").addEventListener("click", (event) => {
  event.preventDefault();
  if (location.pathname !== "/") location.assign("/");
  else setView("public");
});
document.querySelectorAll("[data-category]").forEach((button) => {
  button.addEventListener("click", () => {
    publicCategory = button.dataset.category;
    document.querySelectorAll("[data-category]").forEach((item) => item.classList.toggle("is-active", item === button));
    loadPublicLots();
  });
});
document.querySelector("#certified-only").addEventListener("change", loadPublicLots);
document.querySelector("#ending-soon").addEventListener("change", loadPublicLots);
document.querySelector("#public-search").addEventListener("input", (event) => {
  publicSearch = event.target.value.trim().toLowerCase();
  renderPublicLots();
});
document.querySelector("#clear-public-filters").addEventListener("click", () => {
  publicCategory = "all";
  publicSearch = "";
  document.querySelector("#public-search").value = "";
  document.querySelector("#certified-only").checked = false;
  document.querySelector("#ending-soon").checked = false;
  document.querySelectorAll("[data-category]").forEach((button) => button.classList.toggle("is-active", button.dataset.category === "all"));
  loadPublicLots();
});
document.querySelector("#detail-bid-form").addEventListener("submit", submitPublicBid);
document.querySelector("#detail-channel-action").addEventListener("click", () => {
  const lotId = detailLot?.id;
  ui.detailDialog.close();
  const card = document.querySelector(`.lot-card[data-lot-id="${lotId}"]`);
  card?.scrollIntoView({ behavior: "smooth", block: "center" });
  card?.querySelector(".custom-bid-form input")?.focus({ preventScroll: true });
});
ui.detailDialog.addEventListener("click", (event) => { if (event.target === ui.detailDialog) ui.detailDialog.close(); });
document.querySelector("#member-approvals-open").addEventListener("click", async () => {
  ui.requestsDialog.showModal();
  await loadMemberRequests();
});
document.querySelector("#notification-open").addEventListener("click", async () => {
  if (!verified()) return openAuth();
  ui.notificationDialog.showModal();
  await loadNotifications();
});
ui.notificationDialog.addEventListener("click", (event) => { if (event.target === ui.notificationDialog) ui.notificationDialog.close(); });
document.querySelectorAll("[data-notification-role]").forEach((tab) => tab.addEventListener("click", () => {
  notificationRole = tab.dataset.notificationRole;
  document.querySelectorAll("[data-notification-role]").forEach((item) => {
    item.setAttribute("aria-selected", String(item === tab));
    item.classList.toggle("is-active", item === tab);
  });
  loadNotifications();
}));
document.querySelector("#notifications-unread-only").addEventListener("change", (event) => {
  unreadOnly = event.target.checked;
  loadNotifications();
});
document.querySelector("#mark-all-read").addEventListener("click", async () => {
  try {
    await request("/api/notifications/read-all", { method: "POST" });
    await loadNotifications();
  } catch (error) { setLoadingStatus(document.querySelector("#notification-state"), error.message); }
});
document.querySelector("#notification-preferences-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const payload = {
    sound_enabled: form.elements.sound_enabled.checked,
    toast_enabled: form.elements.toast_enabled.checked,
    channel_enabled: form.elements.channel_enabled.checked,
    quiet_start: form.elements.quiet_start.value || null,
    quiet_end: form.elements.quiet_end.value || null,
    timezone_name: notificationPreferences.timezone_name || "Asia/Colombo"
  };
  try {
    await request("/api/notifications/preferences", { method: "PUT", body: JSON.stringify(payload) });
    notificationPreferences = payload;
    message(document.querySelector("#notification-preferences-message"), "Preferences saved.", true);
  } catch (error) { message(document.querySelector("#notification-preferences-message"), error.message); }
});
document.querySelector("#currency-toggle").addEventListener("click", () => {
  const bidInput = document.querySelector("#detail-bid-amount");
  const bidAmountUsd = displayToUsd(Number(bidInput.value));
  const previousCurrency = displayCurrency;
  displayCurrency = displayCurrency === "USD" ? "LKR" : "USD";
  localStorage.setItem("facet.currency", displayCurrency);
  if (Number.isFinite(bidAmountUsd) && bidAmountUsd > 0) bidInput.value = String(displayCurrency === "LKR" ? Math.round(bidAmountUsd * LKR_PER_USD) : bidAmountUsd);
  updateCurrencyControls(previousCurrency);
  renderPublicLots();
  if (lots.length) renderRoom();
  if (detailLot && ui.detailDialog.open) updateLotDetail(detailLot, detailSource);
  window.renderBuyerWorkspace?.();
  window.renderSellerWorkspace?.();
});
document.querySelector("#watchlist-toggle").addEventListener("click", async () => {
  if (!verified()) return openAuth();
  if (!detailLot || detailSource !== "public") return;
  const watching = document.querySelector("#watchlist-toggle").dataset.watching !== "true";
  try {
    await request(`/api/public/lots/${detailLot.id}/watchlist`, { method: "POST", body: JSON.stringify({ watching }) });
    document.querySelector("#watchlist-toggle").dataset.watching = String(watching);
    document.querySelector("#watchlist-toggle").textContent = watching ? "★ Remove from watchlist" : "☆ Add to watchlist";
  } catch (error) { showToast({ title: "Watchlist update failed", message: error.message, kind: "error" }); }
});
document.querySelector("#lot-inquiry-open").addEventListener("click", () => {
  if (!verified()) return openAuth();
  document.querySelector("#detail-inquiry-form").classList.toggle("is-hidden");
});
document.querySelector("#detail-inquiry-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!detailLot || detailSource !== "public") return;
  try {
    const form = event.currentTarget;
    const result = await request(`/api/public/lots/${detailLot.id}/inquiries`, { method: "POST", body: JSON.stringify({ message: form.elements.message.value }) });
    message(document.querySelector("#inquiry-message"), result.message, true);
    form.reset();
  } catch (error) { message(document.querySelector("#inquiry-message"), error.message); }
});
document.querySelector("#lot-flag-open").addEventListener("click", () => {
  if (!verified()) return openAuth();
  document.querySelector("#detail-flag-form").classList.toggle("is-hidden");
});
document.querySelector("#detail-flag-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!detailLot || detailSource !== "channel" || !activeChannel) return;
  try {
    const form = event.currentTarget;
    const result = await request(`/api/channels/${activeChannel.id}/lots/${detailLot.id}/flags`, { method: "POST", body: JSON.stringify({ reason: form.elements.reason.value }) });
    message(document.querySelector("#flag-message"), result.message, true);
    form.reset();
  } catch (error) { message(document.querySelector("#flag-message"), error.message); }
});

apiFetchJson("/api/health").then(() => {
  ui.apiStatus.textContent = "Sign-in ready";
  ui.apiStatus.classList.add("is-online");
}).catch((error) => {
  ui.apiStatus.textContent = error.message;
  ui.apiStatus.classList.add("is-offline");
});

refreshAccount();
updateCurrencyControls(displayCurrency);
currentView = pendingInvite || new URLSearchParams(location.search).has("channel") ? "private"
  : location.pathname === "/dashboard" ? new URLSearchParams(location.search).get("view") || "buyer" : "public";
setView(currentView);
syncServerClock();
window.setInterval(updateCountdowns, 1000);
window.setInterval(syncServerClock, 30000);
pollTimer = window.setInterval(refreshRoom, REFRESH_MS);
window.setInterval(() => {
  if (document.visibilityState === "visible" && currentView === "public") loadPublicLots();
}, PUBLIC_LOTS_REFRESH_MS);
