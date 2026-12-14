const SELLER_SESSION_KEY = "facet.session";
const SELLER_TOKEN_KEY = "facet.accessToken";
const STORE_KEY = "facet.seller.store";
const LICENSE_KEY = "facet.seller.licenses";
const SETTLEMENT_KEY = "facet.seller.settlements";
const DRAFT_KEY = "facet.seller.drafts";
const SELLER_LKR_PER_USD = 300;

const sellerState = {
  lots: [],
  store: readLocal(STORE_KEY, [
    { id: "SKU-CYS-0842", name: "Midnight in Ceylon", category: "Ceylon sapphire", details: "Ratnapura · No heat", price: 5200, quantity: 1, makeOffer: true, status: "Active", sample: true },
    { id: "SKU-SPN-0192", name: "Carmine Letter", category: "Red spinel", details: "Ratnapura · Unheated", price: 1450, quantity: 1, makeOffer: false, status: "Reserved", sample: true },
    { id: "SKU-TOU-0511", name: "Verdant No. 7 parcel", category: "Tourmaline parcel", details: "Elahera · Heated", price: 2100, quantity: 4, makeOffer: true, status: "Active", sample: true }
  ]),
  licenses: readLocal(LICENSE_KEY, [{
    number: "DEMO-NGJA-0001",
    issueDate: new Date(Date.now() - 30 * 86400000).toISOString(),
    expiryDate: new Date(Date.now() + 335 * 86400000).toISOString(),
    status: "under_review",
    submittedAt: new Date().toISOString(),
    sample: true
  }]),
  settlements: readLocal(SETTLEMENT_KEY, []),
  section: "auctions",
  storeTab: "active",
  range: "30d",
  serverOffset: 0,
  busy: new Set(),
  pendingActions: new Map(),
  apiError: "",
  auctionsLoading: false,
  auctionsLoaded: false,
  timer: null
};
sellerState.quickIncrements = readLocal("facet.seller.quickIncrements", [50, 100, 250]).filter((value) => [50, 100, 250, 500, 1000].includes(Number(value))).map(Number);
if (!sellerState.quickIncrements.length) sellerState.quickIncrements = [50, 100, 250];

const rangeLabels = { "7d": "Last 7 days", "30d": "Last 30 days", "90d": "Last 90 days", "1y": "Last 12 months" };
const sectionContent = {
  auctions: ["Running bids", "A live view of your public and private auction lots, reserve status and closing times."],
  store: ["Fixed-price store", "Manage Buy Now catalog listings, offers and inventory status."],
  licenses: ["Licenses & 1-year validity", "Keep your selling permissions current and your paperwork in one place."],
  analytics: ["Seller analytics", "Understand what sells, where buyers find you and how to grow."],
  settlements: ["Settlements & relists", "Follow dispatches, payout notes and your next listing opportunities."]
};

function readLocal(key, fallback) {
  try {
    const userId = sellerSession()?.user_id || "guest";
    const value = JSON.parse(localStorage.getItem(`${key}:${userId}`) || "null");
    return Array.isArray(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

function auctionSold(lot) {
  return Number(lot.open_bid_count || 0) > 0 && reserveState(lot).text !== "Below Reserve";
}

function sellerBidCount(lot) {
  return Number(lot.open_bid_count || 0) + Number(lot.sealed_bid_count || 0);
}

function sellerLotKey(lot) {
  return `${lot.scope || "public"}:${lot.id}`;
}

function writeLocal(key, value) {
  const userId = sellerSession()?.user_id || "guest";
  localStorage.setItem(`${key}:${userId}`, JSON.stringify(value));
}

function sellerSession() {
  try { return JSON.parse(localStorage.getItem(SELLER_SESSION_KEY) || "null"); }
  catch { return null; }
}

function sellerVerified() {
  return Boolean(sellerSession()?.is_verified && localStorage.getItem(SELLER_TOKEN_KEY));
}

function sellerEscape(value = "") {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function sellerMoney(value) {
  const currency = localStorage.getItem("facet.currency") === "LKR" ? "LKR" : "USD";
  const amount = Number(value || 0) * (currency === "LKR" ? SELLER_LKR_PER_USD : 1);
  return new Intl.NumberFormat(currency === "LKR" ? "en-LK" : "en-US", {
    style: "currency", currency, maximumFractionDigits: 0
  }).format(amount);
}

function sellerDisplayAmount(value) {
  return Number(value || 0) * (localStorage.getItem("facet.currency") === "LKR" ? SELLER_LKR_PER_USD : 1);
}

function sellerCurrency() {
  return localStorage.getItem("facet.currency") === "LKR" ? "LKR" : "USD";
}

function updateSellerCurrencyLabels() {
  const currency = sellerCurrency();
  document.querySelectorAll("[data-currency-label]").forEach((label) => {
    label.textContent = currency;
  });
  const bulkPrice = document.querySelector("#bulk-price");
  if (bulkPrice) {
    bulkPrice.placeholder = `New price (${currency})`;
    bulkPrice.setAttribute("aria-label", `New bulk price in ${currency}`);
  }
}

function sellerDisplayToUsd(value) {
  return Number(value || 0) / (localStorage.getItem("facet.currency") === "LKR" ? SELLER_LKR_PER_USD : 1);
}

function setSellerDisplayCurrency(previousCurrency, nextCurrency) {
  const inputs = [
    document.querySelector("#bulk-price"),
    ...document.querySelectorAll("[data-store-price]"),
    document.querySelector('#seller-auction-form [name="starting_bid"]'),
    document.querySelector('#seller-auction-form [name="reserve_price"]'),
    document.querySelector('#seller-product-form [name="price"]')
  ].filter(Boolean);
  for (const input of inputs) {
    if (!input.value) continue;
    const displayedAmount = Number(input.value);
    const usdAmount = previousCurrency === "LKR" ? displayedAmount / SELLER_LKR_PER_USD : displayedAmount;
    input.value = String(nextCurrency === "LKR" ? Math.round(usdAmount * SELLER_LKR_PER_USD) : Number(usdAmount.toFixed(2)));
  }
  const bulkPrice = document.querySelector("#bulk-price");
  if (bulkPrice) {
    bulkPrice.placeholder = `New price (${nextCurrency})`;
    bulkPrice.setAttribute("aria-label", `New bulk price in ${nextCurrency}`);
  }
}

async function sellerRequest(path, options = {}) {
  return apiFetchJson(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(localStorage.getItem(SELLER_TOKEN_KEY) ? { Authorization: `Bearer ${localStorage.getItem(SELLER_TOKEN_KEY)}` } : {}),
      ...options.headers
    }
  });
}

function sellerMessage(element, text, success = false) {
  element.textContent = text;
  element.classList.toggle("is-success", success);
}

function sellerNow() {
  return Date.now() + sellerState.serverOffset;
}

function countdown(endsAt) {
  const remaining = Math.max(0, new Date(endsAt).getTime() - sellerNow());
  const days = Math.floor(remaining / 86400000);
  const hours = Math.floor((remaining % 86400000) / 3600000);
  const minutes = Math.floor((remaining % 3600000) / 60000);
  const seconds = Math.floor((remaining % 60000) / 1000);
  return days ? `${days}d ${String(hours).padStart(2, "0")}h` : `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function activeLicense() {
  const today = new Date();
  return sellerState.licenses.some((license) => license.status === "active" && new Date(license.expiryDate) >= today);
}

function setSellerSection(section) {
  if (!sectionContent[section]) return;
  sellerState.section = section;
  document.querySelectorAll("[data-seller-section]").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.sellerSection === section);
  });
  document.querySelectorAll("[data-seller-panel]").forEach((panel) => {
    panel.classList.toggle("is-hidden", panel.dataset.sellerPanel !== section);
  });
  document.querySelector("#seller-page-title").textContent = sectionContent[section][0];
  document.querySelector("#seller-page-subtitle").textContent = sectionContent[section][1];
  if (section === "store") renderStore();
  if (section === "licenses") renderLicenses();
  if (section === "analytics") renderAnalytics();
  if (section === "settlements") renderSettlements();
}

function setSellerStatus(message, isError = false, isLoading = false) {
  const status = document.querySelector("#seller-api-message");
  status.textContent = message;
  status.classList.toggle("is-error", isError);
  status.classList.toggle("is-loading", isLoading);
  status.classList.toggle("is-hidden", !message);
  status.setAttribute("aria-busy", String(isLoading));
}

function renderIncrementPreference() {
  document.querySelectorAll("[data-seller-increment]").forEach((button) => {
    const increment = Number(button.dataset.sellerIncrement);
    button.classList.toggle("is-selected", sellerState.quickIncrements.includes(increment));
    button.textContent = `+${sellerMoney(increment)}`;
  });
  const labels = sellerState.quickIncrements.map((value) => `+${sellerMoney(value)}`);
  document.querySelectorAll("[data-seller-increment-label]").forEach((label) => {
    label.textContent = `+${sellerMoney(Number(label.dataset.sellerIncrementLabel))}`;
  });
  document.querySelector("#seller-increment-note").textContent = `New lots: ${labels.join(", ")}`;
}

function reserveState(lot) {
  if (!lot.reserve_price) return { text: "No reserve", css: "reserve-none" };
  const met = Number(lot.current_bid) >= Number(lot.reserve_price);
  return { text: met ? "Reserve Met" : "Below Reserve", css: met ? "reserve-met" : "reserve-below" };
}

function auctionCard(lot) {
  const reserve = reserveState(lot);
  const ended = lot.is_ended || new Date(lot.ends_at).getTime() <= sellerNow();
  const history = (lot.open_history || []).slice(0, 3).map((bid) => `
    <li><span>${sellerEscape(bid.bidder || "Verified bidder")}</span><strong>${sellerMoney(bid.amount)}</strong><time>${bid.created_at ? new Date(bid.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : ""}</time></li>`).join("");
  return `<article class="seller-auction-card" data-seller-lot="${sellerLotKey(lot)}">
    <div class="seller-auction-top"><div><span class="seller-lot-id">LOT / ${String(lot.id).padStart(4, "0")}</span><span class="auction-scope">${lot.scope === "channel" ? `PRIVATE · ${sellerEscape(lot.channel_name || "Channel")}` : "PUBLIC MARKETPLACE"}</span></div><span class="seller-auction-state ${ended ? "is-ended" : "is-live"}">${ended ? "Ended" : "Live"}</span></div>
    <div class="seller-auction-content">
      <div class="seller-auction-gem"><span class="seller-gem-icon">◇</span><div><h3>${sellerEscape(lot.name)}</h3><p>${sellerEscape(lot.category)} · ${Number(lot.carat_weight).toFixed(2)} ct · ${sellerEscape(lot.origin)}</p></div></div>
      <div class="seller-auction-metrics">
        <div><span>Current highest bid</span><strong>${sellerMoney(lot.current_bid)}</strong></div>
        <div><span>Total bids</span><strong>${sellerBidCount(lot)}</strong><small>${lot.scope === "channel" && lot.sealed_bid_count ? `${lot.open_bid_count || 0} open · ${lot.sealed_bid_count} sealed` : "open bids"}</small></div>
        <div><span>Reserve price</span><strong>${lot.reserve_price ? sellerMoney(lot.reserve_price) : "Not set"}</strong><small class="reserve-badge ${reserve.css}">${reserve.text}</small></div>
        <div><span>${ended ? "Auction status" : "Server-synced close"}</span><strong class="seller-countdown" data-seller-countdown="${sellerLotKey(lot)}">${ended ? "Closed" : countdown(lot.ends_at)}</strong><small>${new Date(lot.ends_at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</small></div>
      </div>
      <div class="seller-auction-footer"><span class="extension-count">↗ ${lot.extension_count || 0} anti-sniping extension${lot.extension_count === 1 ? "" : "s"}</span><div class="seller-auction-actions"><button type="button" class="seller-text-action" data-duplicate-auction="${sellerLotKey(lot)}">Duplicate / sell similar</button><button type="button" class="seller-text-action" data-audit-lot="${sellerLotKey(lot)}">Bid & extension audit ↗</button><button type="button" class="whatsapp-copy-button" data-copy-lot="${sellerLotKey(lot)}">◉ Copy WhatsApp update</button></div></div>
      <details class="seller-bid-preview"><summary>Recent open bids <span>${sellerBidCount(lot)} total bids</span></summary><ol>${history || "<li><span>No open bids to display</span></li>"}</ol></details>
    </div>
  </article>`;
}

function renderAuctions() {
  const active = sellerState.lots.filter((lot) => !lot.is_ended && new Date(lot.ends_at).getTime() > sellerNow());
  const ended = sellerState.lots.filter((lot) => lot.is_ended || new Date(lot.ends_at).getTime() <= sellerNow());
  const totalBidCount = active.reduce((sum, lot) => sum + sellerBidCount(lot), 0);
  document.querySelector("#seller-auction-kpis").innerHTML = `
    <article><span>Live auction lots</span><strong>${active.length}</strong><small>Created by your account</small></article>
    <article><span>Active bidding</span><strong>${totalBidCount}</strong><small>Across your open lots</small></article>
    <article><span>Reserve met</span><strong>${active.filter((lot) => reserveState(lot).text === "Reserve Met").length}</strong><small>Of ${active.length} active lots</small></article>
    <article><span>Ended / unsold</span><strong>${ended.length}</strong><small>Ready to review or relist</small></article>`;
  const list = document.querySelector("#seller-auction-list");
  list.innerHTML = active.map(auctionCard).join("");
  document.querySelector("#seller-auction-empty").classList.toggle("is-hidden", active.length > 0 || !sellerState.auctionsLoaded);
  list.querySelectorAll("[data-audit-lot]").forEach((button) => button.addEventListener("click", () => openAudit(button.dataset.auditLot)));
  list.querySelectorAll("[data-copy-lot]").forEach((button) => button.addEventListener("click", () => copyAuctionUpdate(button.dataset.copyLot)));
  list.querySelectorAll("[data-duplicate-auction]").forEach((button) => button.addEventListener("click", () => {
    const lot = sellerState.lots.find((item) => sellerLotKey(item) === button.dataset.duplicateAuction);
    if (lot) {
      openAuctionDialog({ ...lot, name: `${lot.name} · similar` });
      setSellerStatus("Similar-stone draft prepared. Review the lot ID, image, certificate, price and checklist before publishing.");
    }
  }));
}

async function loadSellerAuctions(showLoader = false) {
  if (!sellerVerified()) {
    sellerState.lots = [];
    sellerState.auctionsLoaded = false;
    renderAuctions();
    setSellerStatus("Sign in with a verified account to load your seller-owned auctions. Public marketplace lots remain visible to everyone.", false);
    document.querySelector("#seller-live-label").textContent = "Sign in to sync seller lots";
    return;
  }
  if (sellerState.auctionsLoading) return;
  sellerState.auctionsLoading = true;
  const shouldShowLoader = showLoader && !document.querySelector("#seller-workspace").classList.contains("is-hidden");
  if (shouldShowLoader) window.showDashboardLoader("Loading seller workspace…");
  setSellerStatus("");
  try {
    const result = await sellerRequest("/api/seller/lots");
    if (!Array.isArray(result.lots)) throw new Error("The seller auctions response was invalid.");
    sellerState.lots = result.lots;
    const parsedTime = new Date(result.server_time).getTime();
    if (Number.isFinite(parsedTime)) sellerState.serverOffset = parsedTime - Date.now();
    sellerState.auctionsLoaded = true;
    setSellerStatus("");
    document.querySelector("#seller-live-label").textContent = "Live updates active";
    renderAuctions();
    renderAnalytics();
    renderSettlements();
    updateLicenseSummary();
  } catch (error) {
    sellerState.apiError = error.message;
    setSellerStatus(error.message, true);
    document.querySelector("#seller-live-label").textContent = "Reconnecting";
    renderAuctions();
  } finally {
    sellerState.auctionsLoading = false;
    if (shouldShowLoader) window.hideDashboardLoader();
  }
}

function updateSellerCountdowns() {
  document.querySelectorAll("[data-seller-countdown]").forEach((node) => {
    const lot = sellerState.lots.find((item) => sellerLotKey(item) === node.dataset.sellerCountdown);
    if (lot) node.textContent = new Date(lot.ends_at).getTime() <= sellerNow() ? "Closed" : countdown(lot.ends_at);
  });
}

async function openAudit(key) {
  const [scope, idValue] = key.split(":");
  const lotId = Number(idValue);
  const lot = sellerState.lots.find((item) => sellerLotKey(item) === key);
  if (!lot) return;
  document.querySelector("#seller-audit-title").textContent = `${lot.name} · audit log`;
  document.querySelector("#seller-audit-subtitle").textContent = "Bid and anti-sniping records returned by the auction server.";
  const list = document.querySelector("#seller-audit-list");
  list.setAttribute("aria-busy", "true");
  list.innerHTML = '<li class="is-loading">Loading audit records…</li>';
  document.querySelector("#seller-audit-dialog").showModal();
  try {
    const auditPath = scope === "channel"
      ? `/api/channels/${lot.channel_id}/lots/${lotId}/audit`
      : `/api/public/lots/${lotId}/audit`;
    const records = await sellerRequest(auditPath);
    document.querySelector("#seller-audit-list").innerHTML = records.length ? records.map((record) => {
      const extension = record.kind === "extension";
      const title = extension ? `Anti-sniping extension · +${record.extension_seconds}s` : `Bid placed · ${record.amount == null ? "—" : sellerMoney(record.amount)}`;
      const detail = extension ? `${new Date(record.previous_ends_at).toLocaleString()} → ${new Date(record.ends_at).toLocaleString()}` : record.mode === "sealed" && record.amount == null ? "Sealed bid · amount and bidder hidden" : `Bidder ID ${record.bidder_id}`;
      return `<li class="${extension ? "audit-extension" : "audit-bid"}"><span>${extension ? "↗" : "◆"}</span><div><strong>${title}</strong><small>${sellerEscape(detail)}</small></div><time>${record.created_at ? new Date(record.created_at).toLocaleString() : ""}</time></li>`;
    }).join("") : "<li>No bids or extensions recorded.</li>";
  } catch (error) {
    list.innerHTML = "";
    sellerMessage(document.querySelector("#seller-audit-message"), error.message);
  } finally {
    list.setAttribute("aria-busy", "false");
  }
}

async function copyAuctionUpdate(key) {
  const lot = sellerState.lots.find((item) => sellerLotKey(item) === key);
  if (!lot) return;
  const reserve = reserveState(lot).text;
  const shareUrl = new URL(location.href);
  shareUrl.hash = "";
  if (lot.scope === "channel" && lot.invite_code) {
    shareUrl.pathname = "/dashboard";
    shareUrl.search = new URLSearchParams({ view: "private", invite: lot.invite_code }).toString();
  } else {
    shareUrl.pathname = "/";
    shareUrl.search = "";
  }
  const update = `💎 ${lot.name} · ${Number(lot.carat_weight).toFixed(2)} ct ${lot.category}\n${lot.origin} · ${lot.treatment}\n${lot.scope === "channel" ? `Private channel: ${lot.channel_name}\n` : ""}Current bid: ${sellerMoney(lot.current_bid)}\n${reserve}${lot.reserve_price ? ` · Reserve ${sellerMoney(lot.reserve_price)}` : ""}\n${lot.is_ended ? "Auction ended" : `Closes in ${countdown(lot.ends_at)}`}\n${shareUrl.toString()}`;
  try {
    await navigator.clipboard.writeText(update);
    setSellerStatus("Auction update copied. Share it with your channel or auction audience.");
    window.setTimeout(() => setSellerStatus(""), 3500);
  } catch {
    window.prompt("Copy this WhatsApp update", update);
  }
}

function storeRow(item) {
  const statusOptions = ["Active", "Reserved", "Sold", "Hidden"];
  return `<article class="store-row" data-store-id="${sellerEscape(item.id)}">
    <label class="store-select"><input type="checkbox" data-select-store="${sellerEscape(item.id)}" aria-label="Select ${sellerEscape(item.name)}" /></label>
    <div class="store-stone-mark">◇</div><div class="store-item-details"><span>${item.sample ? "SAMPLE · " : ""}${sellerEscape(item.category)} · ${Number(item.quantity) === 1 ? "Single stone" : `Parcel · ${item.quantity} pcs`}</span><h3>${sellerEscape(item.name)}</h3><p>${sellerEscape(item.details || "")}</p></div>
    <div class="store-sku"><span>SKU / LOT ID</span><strong>${sellerEscape(item.id)}</strong></div>
    <div class="store-price"><span>Fixed price · <b data-currency-label>${sellerCurrency()}</b></span><input class="store-price-input" type="number" min="1" value="${sellerDisplayAmount(item.price)}" data-store-price="${sellerEscape(item.id)}" aria-label="Price for ${sellerEscape(item.name)}" /></div>
    <div class="store-offer"><span>Make Offer</span><strong class="${item.makeOffer ? "offer-on" : ""}">${item.makeOffer ? "Enabled" : "Off"}</strong></div>
    <select class="store-status ${`status-${item.status.toLowerCase()}`}" data-store-status="${sellerEscape(item.id)}" aria-label="Status for ${sellerEscape(item.name)}">${statusOptions.map((option) => `<option ${option === item.status ? "selected" : ""}>${option}</option>`).join("")}</select>
    <button class="seller-text-action duplicate-action" type="button" data-duplicate-store="${sellerEscape(item.id)}">Duplicate / sell similar</button>
  </article>`;
}

function renderStore() {
  const activeView = sellerState.storeTab === "active";
  const products = sellerState.store.filter((item) => item.status !== "Sold");
  const endedLots = sellerState.lots.filter((lot) => lot.is_ended || new Date(lot.ends_at).getTime() <= sellerNow());
  const container = document.querySelector("#seller-store-list");
  if (activeView) {
    container.innerHTML = products.map(storeRow).join("");
  } else {
    const unsoldRows = endedLots.map((lot) => `<article class="relist-row store-ended-row"><div><span>${lot.scope === "channel" ? `PRIVATE · ${sellerEscape(lot.channel_name || "Channel")}` : `LOT / ${String(lot.id).padStart(4, "0")}`} · ${reserveState(lot).text}</span><strong>${sellerEscape(lot.name)}</strong><small>${sellerEscape(lot.category)} · ${Number(lot.carat_weight).toFixed(2)} ct · ${lot.open_bid_count || 0} bids · final bid ${sellerMoney(lot.current_bid)}</small></div><div class="relist-actions"><button type="button" data-store-relist-auction="${sellerLotKey(lot)}">Relist as Auction</button><button type="button" data-store-relist-fixed="${sellerLotKey(lot)}">Move to Fixed-Price Store</button></div></article>`).join("");
    const soldProducts = sellerState.store.filter((item) => item.status === "Sold");
    const soldRows = soldProducts.length ? `<div class="store-sold-heading">Sold Buy Now listings</div>${soldProducts.map(storeRow).join("")}` : "";
    container.innerHTML = `${unsoldRows}${soldRows}`;
  }
  document.querySelector("#store-active-count").textContent = products.length;
  document.querySelector("#store-ended-count").textContent = endedLots.length;
  const empty = document.querySelector("#seller-store-empty");
  const hasRows = activeView ? products.length > 0 : endedLots.length > 0 || sellerState.store.some((item) => item.status === "Sold");
  empty.classList.toggle("is-hidden", hasRows);
  empty.querySelector("h3").textContent = activeView ? "Your catalog starts here" : "No ended / unsold lots yet";
  empty.querySelector("p").textContent = activeView ? "Add a gem with a fixed price, quantity and optional Make Offer setting." : "Lots that have ended will appear here with relist and Buy Now actions.";
  container.querySelectorAll("[data-store-status]").forEach((select) => select.addEventListener("change", () => {
    const record = sellerState.store.find((item) => item.id === select.dataset.storeStatus);
    if (!record) return;
    if (select.value === "Active" && !activeLicense()) {
      select.value = record.status;
      setSellerStatus("Activating a Buy Now listing requires an active verified license. Drafts and hidden listings remain available.", true);
      return;
    }
    record.status = select.value;
    if (record.status === "Sold") record.soldAt = new Date().toISOString();
    writeLocal(STORE_KEY, sellerState.store);
    renderStore();
    renderAnalytics();
    renderSettlements();
  }));
  container.querySelectorAll("[data-store-price]").forEach((input) => input.addEventListener("change", () => {
    const record = sellerState.store.find((item) => item.id === input.dataset.storePrice);
    const price = sellerDisplayToUsd(Number(input.value));
    if (!record || !Number.isFinite(price) || price <= 0) {
      input.value = String(record ? sellerDisplayAmount(record.price) : "");
      return setSellerStatus(`Enter a valid positive price in ${localStorage.getItem("facet.currency")}.`, true);
    }
    record.price = price;
    writeLocal(STORE_KEY, sellerState.store);
    renderStore();
    renderAnalytics();
  }));
  container.querySelectorAll("[data-duplicate-store]").forEach((button) => button.addEventListener("click", () => duplicateProduct(button.dataset.duplicateStore)));
  container.querySelectorAll("[data-store-relist-auction]").forEach((button) => button.addEventListener("click", () => relistAuction(button.dataset.storeRelistAuction)));
  container.querySelectorAll("[data-store-relist-fixed]").forEach((button) => button.addEventListener("click", () => moveToStore(button.dataset.storeRelistFixed)));
}

function renderStorePreservingPriceDrafts() {
  const drafts = new Map(Array.from(document.querySelectorAll("[data-store-price]"), (input) => [input.dataset.storePrice, input.value]));
  renderStore();
  document.querySelectorAll("[data-store-price]").forEach((input) => {
    if (drafts.has(input.dataset.storePrice)) input.value = drafts.get(input.dataset.storePrice);
  });
}

function duplicateProduct(id) {
  const product = sellerState.store.find((item) => item.id === id);
  if (!product) return;
  const copy = { ...product, id: `${product.id}-COPY-${Date.now().toString().slice(-4)}`, name: `${product.name} · similar`, status: "Hidden" };
  sellerState.store.unshift(copy);
  writeLocal(STORE_KEY, sellerState.store);
  renderStore();
  setSellerStatus("A hidden duplicate is ready to edit. Update its SKU, price and gem details before activating.");
  window.setTimeout(() => setSellerStatus(""), 4000);
}

function licenseCard(license) {
  const expiry = new Date(license.expiryDate);
  const issue = new Date(license.issueDate);
  const now = new Date();
  const daysLeft = Math.ceil((expiry.getTime() - now.getTime()) / 86400000);
  const total = Math.max(1, Math.ceil((expiry.getTime() - issue.getTime()) / 86400000));
  const elapsed = Math.max(0, Math.ceil((now.getTime() - issue.getTime()) / 86400000));
  const progress = Math.max(0, Math.min(100, (elapsed / total) * 100));
  let state = license.status;
  if (state === "active" && daysLeft < 0) state = "expired";
  const label = { active: "Verified · Active", under_review: "Submitted · Under Review", expired: "Expired", missing: "Missing" }[state] || "Submitted · Under Review";
  const tone = state === "active" ? "license-green" : state === "under_review" ? "license-blue" : "license-red";
  const warning = state === "active" && daysLeft <= 60 ? `<span class="license-warning-badge">${daysLeft <= 7 ? "7-day renewal" : daysLeft <= 30 ? "30-day renewal" : "60-day renewal"} warning</span>` : "";
  const remaining = state === "active" ? daysLeft < 0 ? "Expired" : `${daysLeft} days remaining` : state === "under_review" ? "Review in progress" : state === "expired" ? "Renewal required" : "No license submitted";
  return `<article class="license-card ${tone}"><div class="license-card-top"><span class="license-status-pill">${label}</span>${license.sample ? `<span class="license-warning-badge">SAMPLE</span>` : ""}${warning}</div><h3>${state === "missing" ? "Gem trading license" : `NGJA License · ${sellerEscape(license.number)}`}</h3>
    <div class="license-dates"><div><span>${state === "under_review" ? "Submitted" : "Issue date"}</span><strong>${(state === "under_review" ? license.submittedAt : license.issueDate) ? new Date(state === "under_review" ? license.submittedAt : license.issueDate).toLocaleDateString() : "—"}</strong></div><div><span>Expiry date</span><strong>${license.expiryDate ? expiry.toLocaleDateString() : "—"}</strong></div><div><span>Validity</span><strong>${remaining}</strong></div></div>
    ${state === "active" ? `<div class="validity-progress"><div><span>1-year validity</span><span>${Math.round(progress)}%</span></div><span class="validity-track"><i style="width:${progress}%"></i></span></div>` : state === "under_review" ? `<div class="review-progress"><i></i><span>Submitted for review · Approval is required before selling</span></div>` : `<div class="license-action-note">${state === "expired" ? "Selling features are paused until renewed." : "Draft listings are available. Upload a license to request review."}</div>`}
    <button type="button" class="seller-text-action" data-renew-license>${state === "active" ? "Renew license ↗" : "Renew / Upload license ↗"}</button></article>`;
}

function renderLicenses() {
  const licenses = sellerState.licenses.slice();
  if (!licenses.length) licenses.push({ number: "", issueDate: "", expiryDate: "", status: "missing" });
  document.querySelector("#license-list").innerHTML = licenses.map(licenseCard).join("");
  document.querySelectorAll("[data-renew-license]").forEach((button) => button.addEventListener("click", openLicenseDialog));
  updateLicenseSummary();
}

function updateLicenseSummary() {
  const label = document.querySelector("#seller-license-summary");
  if (activeLicense()) {
    const license = sellerState.licenses.find((item) => item.status === "active");
    const days = Math.ceil((new Date(license.expiryDate).getTime() - Date.now()) / 86400000);
    label.textContent = days <= 60 ? `Renewal due in ${Math.max(0, days)} days` : "Verified · active";
  } else {
    label.textContent = sellerState.licenses.some((item) => item.status === "under_review") ? "Under review" : "Missing · drafts only";
  }
  const dot = document.querySelector(".license-mini-dot");
  dot.classList.toggle("is-active", activeLicense());
  dot.classList.toggle("is-pending", !activeLicense() && sellerState.licenses.some((item) => item.status === "under_review"));
}

function renderAnalytics() {
  const days = { "7d": 7, "30d": 30, "90d": 90, "1y": 365 }[sellerState.range];
  const cutoff = Date.now() - days * 86400000;
  const lots = sellerState.lots.filter((lot) => new Date(lot.created_at || lot.ends_at).getTime() >= cutoff);
  const store = sellerState.store.filter((item) => new Date(item.createdAt || item.soldAt || Date.now()).getTime() >= cutoff);
  const soldAuction = lots.filter((lot) => (lot.is_ended || new Date(lot.ends_at).getTime() <= sellerNow()) && auctionSold(lot));
  const auctionGross = soldAuction.reduce((sum, lot) => sum + Number(lot.current_bid || 0), 0);
  const storeGross = store.filter((item) => item.status === "Sold").reduce((sum, item) => sum + Number(item.price || 0), 0);
  const gross = auctionGross + storeGross;
  const net = gross * .95;
  const average = soldAuction.length + store.filter((item) => item.status === "Sold").length
    ? gross / (soldAuction.length + store.filter((item) => item.status === "Sold").length) : 0;
  const reserveLots = lots.filter((lot) => lot.reserve_price && (lot.is_ended || new Date(lot.ends_at).getTime() <= sellerNow()));
  const reserveRate = reserveLots.length ? Math.round((reserveLots.filter(auctionSold).length / reserveLots.length) * 100) : 0;
  const avgBids = lots.length ? (lots.reduce((sum, lot) => sum + Number(lot.open_bid_count || 0), 0) / lots.length).toFixed(1) : "0.0";
  const cards = [
    ["Gross sales volume", sellerMoney(gross), "Observed sold lots"],
    ["Net payout estimate", sellerMoney(net), "After estimated 5% marketplace fee"],
    ["Average selling price", sellerMoney(average), "Completed sale records"],
    ["Reserve sell-through", `${reserveRate}%`, `${reserveLots.length} lots with reserve`],
    ["Average bids per lot", avgBids, "Across seller auction lots"]
  ];
  document.querySelector("#seller-analytics-cards").innerHTML = cards.map(([title, value, note]) => `<article><span>${title}</span><strong>${value}</strong><small>${note}</small></article>`).join("");
  document.querySelector("#analytics-period").textContent = rangeLabels[sellerState.range];
  document.querySelector("#seller-revenue-split").innerHTML = `<div class="split-row"><span><i class="split-dot auction-dot"></i>Auction revenue</span><strong>${sellerMoney(auctionGross)}</strong></div><div class="split-track"><i style="width:${gross ? (auctionGross / gross) * 100 : 0}%"></i></div><div class="split-row"><span><i class="split-dot store-dot"></i>Fixed-price / Buy Now</span><strong>${sellerMoney(storeGross)}</strong></div><div class="split-track store-track"><i style="width:${gross ? (storeGross / gross) * 100 : 0}%"></i></div><p>Marketplace fee estimate: ${sellerMoney(gross * .05)}</p>`;
  const publicLots = lots.filter((lot) => lot.scope !== "channel");
  const privateLots = lots.filter((lot) => lot.scope === "channel");
  const publicGross = soldAuction.filter((lot) => lot.scope !== "channel").reduce((sum, lot) => sum + Number(lot.current_bid || 0), 0);
  const privateGross = soldAuction.filter((lot) => lot.scope === "channel").reduce((sum, lot) => sum + Number(lot.current_bid || 0), 0);
  document.querySelector("#seller-channel-comparison").innerHTML = `<div class="channel-performance-row"><span>Public marketplace</span><strong>${publicLots.length} lots</strong><small>${sellerMoney(publicGross)} recorded completed value</small></div><div class="channel-performance-row channel-performance-muted"><span>Private channels</span><strong>${privateLots.length} lots</strong><small>${privateLots.length ? `${sellerMoney(privateGross)} recorded completed value` : "No seller channel lots in this time range."}</small></div>`;
  const groups = new Map();
  const origins = new Map();
  for (const lot of lots) {
    const key = `${lot.category || "Other"} · ${/unheated|no heat/i.test(lot.treatment || "") ? "Unheated" : "Heated / treated"}`;
    groups.set(key, (groups.get(key) || 0) + Number(lot.current_bid || 0));
    origins.set(lot.origin || "Origin not recorded", (origins.get(lot.origin || "Origin not recorded") || 0) + Number(lot.current_bid || 0));
  }
  const renderBars = (values) => {
    const max = Math.max(1, ...values.values());
    return values.size ? Array.from(values.entries()).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, value]) => `<div><span>${sellerEscape(name)}</span><i><b style="width:${(value / max) * 100}%"></b></i><strong>${sellerMoney(value)}</strong></div>`).join("") : `<p class="seller-analytics-empty">Performance trends will appear after your first lot is published.</p>`;
  };
  document.querySelector("#seller-category-bars").innerHTML = renderBars(groups);
  document.querySelector("#seller-origin-bars").innerHTML = renderBars(origins);
}

function renderSettlements() {
  const paid = sellerState.settlements.filter((item) => item.status === "Paid").length;
  const completed = sellerState.lots.filter((lot) => (lot.is_ended || new Date(lot.ends_at).getTime() <= sellerNow()) && auctionSold(lot));
  const generated = completed.map((lot) => {
    const key = sellerLotKey(lot);
    const existing = sellerState.settlements.find((item) => item.id === `LOT-${key}`);
    return {
    id: `LOT-${key}`,
    name: lot.name,
    amount: Number(lot.current_bid || 0),
    status: existing?.status || "Awaiting dispatch",
    createdAt: lot.ends_at,
    source: "Auction"
    };
  });
  const queue = [...generated, ...sellerState.settlements];
  const uniqueQueue = Array.from(new Map(queue.map((item) => [item.id, item])).values());
  document.querySelector("#settlement-summary").innerHTML = `<article><span>Pending settlement / dispatch</span><strong>${uniqueQueue.filter((item) => item.status !== "Paid").length}</strong></article><article><span>Completed payouts</span><strong>${uniqueQueue.filter((item) => item.status === "Paid").length}</strong></article><article><span>Completed auction value</span><strong>${sellerMoney(completed.reduce((sum, lot) => sum + Number(lot.current_bid || 0), 0))}</strong></article>`;
  document.querySelector("#settlement-list").innerHTML = uniqueQueue.length ? uniqueQueue.map((item) => `<article class="settlement-row"><span class="settlement-mark">↗</span><div><strong>${sellerEscape(item.name)}</strong><small>${sellerEscape(item.id)} · ${sellerEscape(item.source || "Buy Now")} · ${item.createdAt ? new Date(item.createdAt).toLocaleDateString() : "Local record"}</small></div><strong>${sellerMoney(item.amount)}</strong><span class="settlement-status">${sellerEscape(item.status)}</span>${item.status !== "Paid" ? `<button type="button" class="settlement-next" data-settlement-next="${sellerEscape(item.id)}">${item.status === "Awaiting dispatch" ? "Mark dispatched" : "Mark paid"}</button>` : ""}</article>`).join("") : `<div class="seller-empty"><h3>No pending settlements</h3><p>Completed sales and seller payout records will appear here.</p></div>`;
  const ended = sellerState.lots.filter((lot) => lot.is_ended || new Date(lot.ends_at).getTime() <= sellerNow());
  document.querySelector("#relist-list").innerHTML = ended.length ? ended.map((lot) => `<article class="relist-row"><div><span>${lot.scope === "channel" ? `PRIVATE · ${sellerEscape(lot.channel_name || "Channel")}` : `LOT / ${String(lot.id).padStart(4, "0")}`} · ${reserveState(lot).text}</span><strong>${sellerEscape(lot.name)}</strong><small>Final bid ${sellerMoney(lot.current_bid)} · ${lot.open_bid_count || 0} bids</small></div><div class="relist-actions"><button type="button" data-relist-auction="${sellerLotKey(lot)}">Relist as Auction</button><button type="button" data-relist-store="${sellerLotKey(lot)}">Move to Fixed-Price Store</button></div></article>`).join("") : `<p class="seller-empty-inline">Ended lots that did not meet reserve will be ready to relist here.</p>`;
  document.querySelectorAll("[data-relist-auction]").forEach((button) => button.addEventListener("click", () => relistAuction(button.dataset.relistAuction)));
  document.querySelectorAll("[data-relist-store]").forEach((button) => button.addEventListener("click", () => moveToStore(button.dataset.relistStore)));
  document.querySelectorAll("[data-settlement-next]").forEach((button) => button.addEventListener("click", () => advanceSettlement(button.dataset.settlementNext)));
}

function advanceSettlement(id) {
  const current = sellerState.settlements.find((item) => item.id === id);
  const generated = sellerState.lots.find((lot) => `LOT-${sellerLotKey(lot)}` === id);
  const nextStatus = current?.status === "Dispatched" ? "Paid" : current?.status === "Paid" ? "Paid" : "Dispatched";
  const update = {
    id,
    name: current?.name || generated?.name || id,
    amount: current?.amount || generated?.current_bid || 0,
    createdAt: current?.createdAt || generated?.ends_at || new Date().toISOString(),
    source: "Auction",
    status: nextStatus
  };
  sellerState.settlements = [update, ...sellerState.settlements.filter((item) => item.id !== id)];
  writeLocal(SETTLEMENT_KEY, sellerState.settlements);
  renderSettlements();
}

async function relistAuction(key) {
  const lot = sellerState.lots.find((item) => sellerLotKey(item) === key);
  if (!lot) return;
  if (!activeLicense()) {
    setSellerSection("licenses");
    setSellerStatus("Relisting requires an active verified license. Save a draft and submit your license for review.");
    openAuctionDialog(lot);
    return;
  }
  openAuctionDialog(lot);
}

function moveToStore(key) {
  const lot = sellerState.lots.find((item) => sellerLotKey(item) === key);
  if (!lot) return;
  const product = {
    id: `LOT-${sellerLotKey(lot)}`,
    name: lot.name,
    category: lot.category,
    details: `${lot.origin} · ${lot.treatment}`,
    price: Math.max(Number(lot.current_bid || 0), Number(lot.reserve_price || 0)),
    quantity: 1,
    makeOffer: false,
    status: "Hidden"
  };
  sellerState.store.unshift(product);
  writeLocal(STORE_KEY, sellerState.store);
  setSellerSection("store");
  setSellerStatus("Moved to your fixed-price store as Hidden. Verify your license before activation.");
}

function openAuctionDialog(sourceLot = null) {
  const form = document.querySelector("#seller-auction-form");
  form.reset();
  document.querySelectorAll("[data-reserve-preset]").forEach((button) => button.classList.remove("is-selected"));
  form.querySelectorAll('input[name="quick_increments"]').forEach((input) => {
    input.checked = sellerState.quickIncrements.includes(Number(input.value));
  });
  if (sourceLot) {
    form.elements.name.value = sourceLot.name;
    form.elements.category.value = sourceLot.category || "Sapphire";
    form.elements.carat_weight.value = sourceLot.carat_weight;
    form.elements.origin.value = sourceLot.origin;
    form.elements.treatment.value = sourceLot.treatment;
    form.elements.certificate_lab.value = sourceLot.certificate_lab || "";
    form.elements.certificate_number.value = sourceLot.certificate_number || "";
    form.elements.starting_bid.value = Math.max(1, sellerDisplayAmount(sourceLot.current_bid || sourceLot.starting_bid || 1));
    form.elements.reserve_price.value = sourceLot.reserve_price ? sellerDisplayAmount(sourceLot.reserve_price) : "";
    form.elements.image_url.value = sourceLot.image_url || "";
  }
  const date = new Date(Date.now() + 24 * 3600000);
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  form.elements.ends_at.value = date.toISOString().slice(0, 16);
  document.querySelector("#seller-auction-dialog").showModal();
}

function openLicenseDialog() {
  const form = document.querySelector("#license-form");
  form.reset();
  document.querySelector("#license-dialog").showModal();
}

function lockButton(button, task) {
  const existingKey = button.dataset.actionKey;
  if (existingKey && sellerState.pendingActions.has(existingKey)) return sellerState.pendingActions.get(existingKey);
  if (button.disabled) return Promise.resolve();
  button.disabled = true;
  const actionKey = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
  button.dataset.actionKey = actionKey;
  const action = Promise.resolve().then(task).finally(() => {
    sellerState.pendingActions.delete(actionKey);
    button.disabled = false;
    delete button.dataset.actionKey;
  });
  sellerState.pendingActions.set(actionKey, action);
  return action;
}

document.querySelectorAll("[data-seller-section]").forEach((button) => button.addEventListener("click", () => setSellerSection(button.dataset.sellerSection)));
document.querySelectorAll("[data-seller-create]").forEach((button) => button.addEventListener("click", () => openAuctionDialog()));
document.querySelector("#seller-create-auction").addEventListener("click", () => openAuctionDialog());
document.querySelector("#seller-refresh-auctions").addEventListener("click", () => loadSellerAuctions(true));
document.querySelector("#seller-add-product").addEventListener("click", () => document.querySelector("#seller-product-dialog").showModal());
document.querySelector("#license-upload-open").addEventListener("click", openLicenseDialog);
document.querySelectorAll("[data-store-tab]").forEach((button) => button.addEventListener("click", () => {
  sellerState.storeTab = button.dataset.storeTab;
  document.querySelectorAll("[data-store-tab]").forEach((tab) => tab.classList.toggle("is-active", tab === button));
  renderStore();
}));
document.querySelectorAll("[data-range]").forEach((button) => button.addEventListener("click", () => {
  sellerState.range = button.dataset.range;
  document.querySelectorAll("[data-range]").forEach((range) => range.classList.toggle("is-active", range === button));
  renderAnalytics();
}));
document.querySelectorAll("[data-seller-increment]").forEach((button) => button.addEventListener("click", () => {
  const increment = Number(button.dataset.sellerIncrement);
  const selected = sellerState.quickIncrements.includes(increment);
  if (selected && sellerState.quickIncrements.length === 1) return setSellerStatus("At least one quick-bid increment is required.", true);
  sellerState.quickIncrements = selected
    ? sellerState.quickIncrements.filter((value) => value !== increment)
    : [...sellerState.quickIncrements, increment].sort((a, b) => a - b);
  writeLocal("facet.seller.quickIncrements", sellerState.quickIncrements);
  renderIncrementPreference();
}));
document.querySelectorAll("[data-reserve-preset]").forEach((button) => button.addEventListener("click", () => {
  const form = document.querySelector("#seller-auction-form");
  const starting = Number(form.elements.starting_bid.value);
  if (button.dataset.reservePreset === "none") form.elements.reserve_price.value = "";
  else if (starting > 0) form.elements.reserve_price.value = String(Math.ceil(starting * (1 + Number(button.dataset.reservePreset) / 100)));
  document.querySelectorAll("[data-reserve-preset]").forEach((item) => item.classList.toggle("is-selected", item === button));
}));
document.querySelector("#seller-auction-form").elements.starting_bid.addEventListener("input", () => {
  const selectedPreset = document.querySelector("[data-reserve-preset].is-selected");
  if (selectedPreset && selectedPreset.dataset.reservePreset !== "none") {
    const form = document.querySelector("#seller-auction-form");
    const start = Number(form.elements.starting_bid.value);
    if (start > 0) form.elements.reserve_price.value = String(Math.ceil(start * (1 + Number(selectedPreset.dataset.reservePreset) / 100)));
  }
});
document.querySelector("#bulk-apply").addEventListener("click", () => {
  const priceValue = document.querySelector("#bulk-price").value;
  const statusValue = document.querySelector("#bulk-status").value;
  const price = sellerDisplayToUsd(Number(priceValue));
  if (!priceValue && !statusValue) return setSellerStatus("Enter a bulk price or choose a listing status.", true);
  if (priceValue && (!Number.isFinite(price) || price <= 0)) return setSellerStatus(`Enter a valid ${localStorage.getItem("facet.currency")} price before applying bulk edits.`, true);
  const selected = Array.from(document.querySelectorAll("[data-select-store]:checked")).map((input) => input.dataset.selectStore);
  if (!selected.length) return setSellerStatus("Select one or more catalog items first.", true);
  if (statusValue === "Active" && !activeLicense()) return setSellerStatus("Bulk activation requires an active verified license.", true);
  sellerState.store = sellerState.store.map((item) => selected.includes(item.id) ? {
    ...item,
    ...(priceValue ? { price } : {}),
    ...(statusValue ? { status: statusValue, ...(statusValue === "Sold" ? { soldAt: new Date().toISOString() } : {}) } : {})
  } : item);
  writeLocal(STORE_KEY, sellerState.store);
  renderStore();
  setSellerStatus(`Updated ${selected.length} selected listing${selected.length === 1 ? "" : "s"}.`);
});

document.querySelector("#seller-product-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const product = {
    id: String(data.get("sku")).trim(),
    name: String(data.get("name")).trim(),
    category: String(data.get("category")).trim(),
    details: String(data.get("details") || "").trim(),
    price: sellerDisplayToUsd(Number(data.get("price"))),
    quantity: Number(data.get("quantity")),
    makeOffer: form.elements.make_offer.checked,
    status: "Hidden"
  };
  if (sellerState.store.some((item) => item.id.toLowerCase() === product.id.toLowerCase())) {
    return sellerMessage(document.querySelector("#seller-product-message"), "That SKU / lot ID already exists in your local catalog.");
  }
  product.createdAt = new Date().toISOString();
  sellerState.store.unshift(product);
  writeLocal(STORE_KEY, sellerState.store);
  form.reset();
  document.querySelector("#seller-product-dialog").close();
  setSellerSection("store");
  setSellerStatus("Catalog item saved as Hidden. Activate it after confirming your license and listing details.");
});

document.querySelector("#license-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const expiryDate = String(data.get("expiry_date"));
  const issueDate = String(data.get("issue_date"));
  if (new Date(expiryDate) <= new Date(issueDate)) {
    return sellerMessage(document.querySelector("#license-message"), "Expiry date must be later than the issue date.");
  }
  sellerState.licenses.unshift({
    number: String(data.get("number")).trim(),
    issueDate,
    expiryDate,
    status: "under_review",
    submittedAt: new Date().toISOString(),
    fileName: form.elements.file_name.files[0]?.name || ""
  });
  writeLocal(LICENSE_KEY, sellerState.licenses);
  form.reset();
  document.querySelector("#license-dialog").close();
  renderLicenses();
  setSellerStatus("License details saved on this device. Publishing remains disabled until verification is complete.");
});

document.querySelector("#seller-auction-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!activeLicense()) return sellerMessage(document.querySelector("#seller-auction-message"), "Publishing requires an active verified license. Save as a draft or upload a license for review.");
  if (!sellerVerified()) return sellerMessage(document.querySelector("#seller-auction-message"), "Verify your account before publishing an auction lot.");
  const form = event.currentTarget;
  const submit = form.querySelector("[type=submit]");
  await lockButton(submit, async () => {
    const checklist = ["check_photos", "check_certificate", "check_details"];
    if (!checklist.every((name) => form.elements[name].checked)) {
      return sellerMessage(document.querySelector("#seller-auction-message"), "Complete every media, certificate and listing-detail check before publishing.");
    }
    const data = new FormData(form);
    if (form.elements.check_certificate.checked && (!data.get("certificate_lab") || !data.get("certificate_number"))) {
      return sellerMessage(document.querySelector("#seller-auction-message"), "Add the certificate lab and number before confirming the certificate checklist.");
    }
    const payload = {
      name: String(data.get("name")).trim(),
      category: String(data.get("category")).trim(),
      carat_weight: Number(data.get("carat_weight")),
      origin: String(data.get("origin")).trim(),
      treatment: String(data.get("treatment")).trim(),
      certificate_lab: String(data.get("certificate_lab")).trim() || null,
      certificate_number: String(data.get("certificate_number")).trim() || null,
      image_url: String(data.get("image_url")).trim() || null,
      starting_bid: sellerDisplayToUsd(Number(data.get("starting_bid"))),
      reserve_price: data.get("reserve_price") ? sellerDisplayToUsd(Number(data.get("reserve_price"))) : null,
      ends_at: new Date(String(data.get("ends_at"))).toISOString(),
      anti_sniping_seconds: Number(data.get("anti_sniping_seconds")),
      quick_increments: data.getAll("quick_increments").map(Number)
    };
    if (!payload.quick_increments.length) {
      return sellerMessage(document.querySelector("#seller-auction-message"), "Choose at least one quick-bid increment for buyers.");
    }
    try {
      await sellerRequest("/api/public/lots", { method: "POST", body: JSON.stringify(payload) });
      form.reset();
      document.querySelector("#seller-auction-dialog").close();
      await loadSellerAuctions();
    } catch (error) {
      sellerMessage(document.querySelector("#seller-auction-message"), error.message);
    }
  });
});

document.querySelector("#seller-save-draft").addEventListener("click", () => {
  const form = document.querySelector("#seller-auction-form");
  const data = Object.fromEntries(new FormData(form).entries());
  const drafts = readLocal(DRAFT_KEY, []);
  drafts.unshift({ ...data, id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()), savedAt: new Date().toISOString() });
  writeLocal(DRAFT_KEY, drafts);
  sellerMessage(document.querySelector("#seller-auction-message"), "Auction draft saved on this device. It has not been published.", true);
});

document.querySelector("#seller-notifications").addEventListener("click", async () => {
  const sellerTab = document.querySelector('[data-notification-role="seller"]');
  sellerTab?.click();
  document.querySelector("#notification-open").click();
});

document.querySelector("#seller-invoice-summary").addEventListener("click", () => {
  const ended = sellerState.lots.filter((lot) => (lot.is_ended || new Date(lot.ends_at).getTime() <= sellerNow()) && auctionSold(lot));
  const gross = ended.reduce((sum, lot) => sum + Number(lot.current_bid || 0), 0);
  document.querySelector("#invoice-summary-content").innerHTML = `<div class="invoice-summary-row"><span>Completed auction value</span><strong>${sellerMoney(gross)}</strong></div><div class="invoice-summary-row"><span>Estimated marketplace fee (5%)</span><strong>− ${sellerMoney(gross * .05)}</strong></div><div class="invoice-summary-row invoice-total"><span>Estimated net payout</span><strong>${sellerMoney(gross * .95)}</strong></div><p class="seller-data-note">Estimate only. Confirm final fees and taxes before payout.</p>`;
  document.querySelector("#invoice-dialog").showModal();
});

document.querySelectorAll("[data-close-dialog]").forEach((button) => {
  button.addEventListener("click", () => document.querySelector(`#${button.dataset.closeDialog}`).close());
});
document.querySelectorAll(".seller-dialog").forEach((dialog) => dialog.addEventListener("click", (event) => {
  if (event.target === dialog) dialog.close();
}));

window.loadSellerWorkspace = () => {
  const session = sellerSession();
  document.querySelector("#seller-account-name").textContent = session?.displayName || session?.phone_number || "Your workspace";
  updateSellerCurrencyLabels();
  document.querySelector("#seller-currency-note").textContent = sellerCurrency();
  setSellerStatus("");
  loadSellerAuctions(true);
  if (sellerVerified()) {
    window.primeSellerRealtime?.().catch((error) => setSellerStatus(error.message, true));
  }
  window.refreshSellerNotifications();
  renderIncrementPreference();
};

window.refreshSellerNotifications = () => {
  if (!sellerVerified()) {
    document.querySelector("#seller-alert-count").textContent = "0";
    return;
  }
  sellerRequest("/api/notifications?role=seller&limit=1").then((result) => {
    document.querySelector("#seller-alert-count").textContent = result.unread_by_role?.seller || 0;
  }).catch(() => { document.querySelector("#seller-alert-count").textContent = "—"; });
};

window.refreshSellerLots = () => {
  if (document.querySelector("#seller-workspace") && !document.querySelector("#seller-workspace").classList.contains("is-hidden")) {
    loadSellerAuctions();
  }
};

window.renderSellerWorkspace = () => {
  updateSellerCurrencyLabels();
  document.querySelector("#seller-currency-note").textContent = sellerCurrency();
  renderIncrementPreference();
  renderAuctions();
  renderStorePreservingPriceDrafts();
  renderAnalytics();
  renderSettlements();
};

window.setSellerDisplayCurrency = setSellerDisplayCurrency;

updateSellerCurrencyLabels();
renderAuctions();
renderStore();
renderLicenses();
renderAnalytics();
renderSettlements();
sellerState.timer = window.setInterval(updateSellerCountdowns, 1000);
window.setInterval(() => {
  if (document.visibilityState === "visible" && !document.querySelector("#seller-workspace").classList.contains("is-hidden")) loadSellerAuctions();
}, 12000);
