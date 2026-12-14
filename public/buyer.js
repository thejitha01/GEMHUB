(() => {
  const SESSION_KEY = "facet.session";
  const TOKEN_KEY = "facet.accessToken";
  const LKR_PER_USD = 300;
  const SEARCH_KEY = "facet.buyer.savedSearches";
  const PROXY_KEY = "facet.buyer.proxyCeilings";
  const ORDER_KEY = "facet.buyer.orderSteps";
  const ORDER_STEPS = ["Payment Pending", "Payment Verified", "Verification / Lab Check", "Insured Dispatch", "Delivered"];
  const PAGE_COPY = {
    activity: ["Active bids & watchlist", "Track your public and private bids, closing times, and saved gems."],
    orders: ["Won lots & orders", "Review auction wins, payment deadlines, and your local order checklist."],
    vault: ["Gem portfolio / digital vault", "Keep acquired gems, certificate details, and purchase summaries together."],
    analytics: ["Buyer analytics & history", "Review your spend, bidding outcomes, stone profile, and server-recorded bids."],
    account: ["Account & my channels", "Review account status, private memberships, and invite-code requests."]
  };
  const state = {
    data: null,
    publicLots: [],
    serverOffset: 0,
    realtimePrimed: false,
    loading: false,
    activeList: "bids",
    section: "activity",
    range: "30d",
    historySearch: "",
    pending: new Set(),
    idempotency: new Map()
  };
  const proxyDrafts = new Map();

  function scopedStorageKey(key) {
    const userId = buyerSession()?.user_id || "guest";
    return `${key}:${userId}`;
  }

  function readLocal(key, fallback) {
    try {
      const value = JSON.parse(localStorage.getItem(scopedStorageKey(key)) || "null");
      return Array.isArray(value) ? value : fallback;
    } catch {
      return fallback;
    }
  }

  function writeLocal(key, value) {
    localStorage.setItem(scopedStorageKey(key), JSON.stringify(value));
  }

  function buyerSession() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); }
    catch { return null; }
  }

  function verified() {
    return Boolean(buyerSession()?.is_verified && localStorage.getItem(TOKEN_KEY));
  }

  function escapeHtml(value = "") {
    return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  }

  function money(value) {
    const currency = localStorage.getItem("facet.currency") === "LKR" ? "LKR" : "USD";
    const amount = Number(value || 0) * (currency === "LKR" ? LKR_PER_USD : 1);
    return new Intl.NumberFormat(currency === "LKR" ? "en-LK" : "en-US", {
      style: "currency", currency, maximumFractionDigits: 0
    }).format(amount);
  }

  function displayAmount(value) {
    return Number(value || 0) * (localStorage.getItem("facet.currency") === "LKR" ? LKR_PER_USD : 1);
  }

  function displayToUsd(value) {
    return Number(value || 0) / (localStorage.getItem("facet.currency") === "LKR" ? LKR_PER_USD : 1);
  }

  function serverNow() {
    return Date.now() + state.serverOffset;
  }

  function countdown(endsAt) {
    const seconds = Math.max(0, Math.floor((new Date(endsAt).getTime() - serverNow()) / 1000));
    if (!seconds) return "Closed";
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainder = seconds % 60;
    return days ? `${days}d ${hours}h ${minutes}m` : `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
  }

  function timeWarning(lot) {
    const seconds = Math.floor((new Date(lot.ends_at).getTime() - serverNow()) / 1000);
    if (seconds <= 0) return "";
    if (seconds <= 60) return `<span class="buyer-ending buyer-ending-critical">1m · final minute</span>`;
    if (seconds <= 600) return `<span class="buyer-ending buyer-ending-soon">10m · closing soon</span>`;
    return "";
  }

  async function request(path, options = {}) {
    return apiFetchJson(path, {
      ...options,
      headers: { "Content-Type": "application/json", ...(localStorage.getItem(TOKEN_KEY) ? { Authorization: `Bearer ${localStorage.getItem(TOKEN_KEY)}` } : {}), ...options.headers }
    });
  }

  function actionKey(scope, lotId, amount) {
    const key = `${scope}:${lotId}:open:${amount}`;
    if (!state.idempotency.has(key)) {
      state.idempotency.set(key, crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);
    }
    return key;
  }

  function lotKey(lot) {
    return `${lot.scope}:${lot.id}`;
  }

  function proxyCeilings() {
    try {
      const value = JSON.parse(localStorage.getItem(scopedStorageKey(PROXY_KEY)) || "{}");
      return value && typeof value === "object" && !Array.isArray(value) ? value : {};
    } catch {
      return {};
    }
  }

  function setStatus(text, isError = false, isLoading = false) {
    const node = document.querySelector("#buyer-api-message");
    node.textContent = text;
    node.classList.toggle("is-error", isError);
    node.classList.toggle("is-loading", isLoading);
    node.classList.toggle("is-hidden", !text);
    node.setAttribute("aria-busy", String(isLoading));
  }

  function setSection(section) {
    if (!PAGE_COPY[section]) return;
    state.section = section;
    document.querySelectorAll("[data-buyer-section]").forEach((button) => {
      button.classList.toggle("is-active", button.dataset.buyerSection === section);
    });
    document.querySelectorAll("[data-buyer-panel]").forEach((panel) => {
      panel.classList.toggle("is-hidden", panel.dataset.buyerPanel !== section);
    });
    document.querySelector("#buyer-page-title").textContent = PAGE_COPY[section][0];
    document.querySelector("#buyer-page-subtitle").textContent = PAGE_COPY[section][1];
    if (section === "orders") renderOrders();
    if (section === "vault") renderVault();
    if (section === "analytics") renderAnalytics();
    if (section === "account") renderTrust();
  }

  function bidCard(lot) {
    const key = lotKey(lot);
    const badges = {
      winning: ["Winning / Highest Bidder", "buyer-badge-winning"],
      outbid: ["Outbid", "buyer-badge-outbid"],
      sealed_submitted: ["Sealed Bid Submitted", "buyer-badge-sealed"],
      won: ["Won lot", "buyer-badge-winning"],
      unsold: ["Reserve not met", "buyer-badge-muted"],
      closed: ["Auction closed", "buyer-badge-muted"]
    };
    const [label, badge] = badges[lot.status] || ["Bid recorded", "buyer-badge-muted"];
    const end = lot.is_ended ? "Auction closed" : `Closes in ${countdown(lot.ends_at)}`;
    const increments = Array.isArray(lot.quick_increments) ? lot.quick_increments : [50, 100, 250];
    const ceiling = proxyDrafts.has(key) ? proxyDrafts.get(key) : proxyCeilings()[key];
    const currency = localStorage.getItem("facet.currency") === "LKR" ? "LKR" : "USD";
    const sealedNote = lot.sealed_submitted ? `<small class="buyer-sealed-note">Your sealed bid is private from other members.</small>` : "";
    const counter = lot.status === "outbid" && !lot.is_ended
      ? `<button type="button" class="button button-dark buyer-counter-button" data-buyer-counter="${key}">Quick-counter at ${money(Number(lot.current_bid) + Number(increments[0] || 50))}</button>`
      : "";
    return `<article class="buyer-lot-card">
      <div class="buyer-lot-card-top"><span class="buyer-scope-label">${lot.scope === "channel" ? `PRIVATE · ${escapeHtml(lot.channel_name || "Channel")}` : "PUBLIC MARKETPLACE"}</span><span class="buyer-status-badge ${badge}">${label}</span></div>
      <div class="buyer-lot-card-main"><div><h3>${escapeHtml(lot.name)}</h3><p>${escapeHtml(lot.category || "Gemstone")} · ${Number(lot.carat_weight).toFixed(2)} ct · ${escapeHtml(lot.origin)}</p><small>${escapeHtml(lot.treatment)}${lot.certificate_lab ? ` · ${escapeHtml(lot.certificate_lab)} ${escapeHtml(lot.certificate_number || "")}` : ""}</small>${sealedNote}</div><div class="buyer-bid-prices"><span>Current highest</span><strong>${money(lot.current_bid)}</strong></div></div>
      <div class="buyer-lot-meta"><span>Your ${lot.my_bid_mode === "sealed" ? "sealed " : ""}bid · <strong>${money(lot.my_bid)}</strong></span><span>${lot.my_bid_count} bid${lot.my_bid_count === 1 ? "" : "s"} · <strong data-buyer-countdown="${key}">${escapeHtml(end)}</strong></span>${timeWarning(lot)}</div>
      <div class="buyer-lot-actions">${counter}<button type="button" class="buyer-quiet-action" data-buyer-audit="${key}">Bid audit</button><button type="button" class="buyer-quiet-action" data-buyer-inquiry="${key}">Ask seller / inspection</button></div>
      ${lot.my_bid_mode !== "sealed" && !lot.is_ended ? `<div class="buyer-proxy-row"><label>Max proxy bid <span>(${currency} ceiling)</span><input type="number" min="${displayAmount(Number(lot.current_bid) + 1)}" step="${currency === "LKR" ? "1" : "0.01"}" value="${ceiling ? displayAmount(ceiling) : ""}" data-proxy-input="${key}" placeholder="Set a maximum" /></label><button type="button" class="buyer-quiet-action" data-proxy-save="${key}">${ceiling ? "Update ceiling" : "Save ceiling"}</button><small>This is a reminder only. Place your bids manually.</small></div>` : ""}
    </article>`;
  }

  function watchCard(lot) {
    const warning = timeWarning(lot);
    return `<article class="buyer-lot-card buyer-watch-card">
      <div class="buyer-lot-card-top"><span class="buyer-scope-label">PUBLIC WATCHLIST</span><span class="buyer-status-badge ${lot.is_ended ? "buyer-badge-muted" : "buyer-badge-watch"}">${lot.is_ended ? "Ended" : "Watching"}</span></div>
      <div class="buyer-lot-card-main"><div><h3>${escapeHtml(lot.name)}</h3><p>${escapeHtml(lot.category)} · ${Number(lot.carat_weight).toFixed(2)} ct · ${escapeHtml(lot.origin)}</p><small>${escapeHtml(lot.treatment)}${lot.certificate_lab ? ` · ${escapeHtml(lot.certificate_lab)} certified` : ""}</small></div><div class="buyer-bid-prices"><span>Current highest</span><strong>${money(lot.current_bid)}</strong></div></div>
      <div class="buyer-lot-meta"><span>${lot.open_bid_count || 0} bids · ${lot.is_ended ? "Auction closed" : `Closes in ${countdown(lot.ends_at)}`}</span>${warning}</div>
      <div class="buyer-lot-actions"><button type="button" class="buyer-quiet-action" data-buyer-unwatch="${lot.id}">Remove from watchlist</button><button type="button" class="buyer-quiet-action" data-buyer-audit="public:${lot.id}">Bid audit</button><button type="button" class="buyer-quiet-action" data-buyer-inquiry="public:${lot.id}">Ask seller</button></div>
    </article>`;
  }

  function renderActivity() {
    const data = state.data;
    const active = (data?.active_bids || []).filter((lot) => !lot.is_ended);
    const watchlist = data?.watchlist || [];
    document.querySelector("#buyer-active-stats").innerHTML = [
      ["Active lots", active.length, "Across public and approved private channels"],
      ["Winning", active.filter((lot) => lot.status === "winning").length, "Currently highest open bid"],
      ["Outbid", active.filter((lot) => lot.status === "outbid").length, "Quick counter available"],
      ["Saved gems", watchlist.filter((lot) => !lot.is_ended).length, "Public watchlist entries"]
    ].map(([label, value, note]) => `<article><span>${label}</span><strong>${value}</strong><small>${note}</small></article>`).join("");
    document.querySelector("#buyer-bid-count").textContent = active.length;
    document.querySelector("#buyer-watch-count").textContent = watchlist.length;
    const bidsNode = document.querySelector("#buyer-active-bids");
    bidsNode.innerHTML = active.length ? active.map(bidCard).join("") : "";
    document.querySelector("#buyer-bids-empty").classList.toggle("is-hidden", active.length > 0);
    const watchNode = document.querySelector("#buyer-watchlist");
    watchNode.innerHTML = watchlist.length ? watchlist.map(watchCard).join("") : "";
    document.querySelector("#buyer-watchlist-empty").classList.toggle("is-hidden", watchlist.length > 0);
    document.querySelectorAll("[data-buyer-list]").forEach((button) => {
      button.classList.toggle("is-active", button.dataset.buyerList === state.activeList);
    });
    document.querySelector("#buyer-bids-panel").classList.toggle("is-hidden", state.activeList !== "bids");
    document.querySelector("#buyer-watchlist-panel").classList.toggle("is-hidden", state.activeList !== "watchlist");
    bindActivityActions();
    renderSavedSearches();
  }

  async function locked(button, key, task) {
    if (state.pending.has(key) || button.disabled) return;
    state.pending.add(key);
    button.disabled = true;
    try { await task(); }
    finally {
      state.pending.delete(key);
      button.disabled = false;
    }
  }

  function bindActivityActions() {
    document.querySelectorAll("[data-buyer-counter]").forEach((button) => button.addEventListener("click", async () => {
      const lot = state.data?.active_bids.find((item) => lotKey(item) === button.dataset.buyerCounter);
      if (!lot) return;
      await locked(button, `counter:${lotKey(lot)}`, async () => {
        const increment = Number((lot.quick_increments || [50])[0]) || 50;
        const ceiling = Number(proxyCeilings()[lotKey(lot)]);
        const amount = ceiling > Number(lot.current_bid)
          ? Math.min(ceiling, Number(lot.current_bid) + increment)
          : Number(lot.current_bid) + increment;
        const key = actionKey(lot.scope, lot.id, amount);
        const path = lot.scope === "channel"
          ? `/api/lots/${lot.id}/bids`
          : `/api/public/lots/${lot.id}/bids`;
        try {
          await request(path, { method: "POST", body: JSON.stringify({ amount, mode: "open", idempotency_key: state.idempotency.get(key) }) });
          state.idempotency.delete(key);
          await loadWorkspace();
          setStatus(`Counter bid placed for ${lot.name}: ${money(amount)}.`);
        } catch (error) {
          setStatus(error.message, true);
        }
      });
    }));
    document.querySelectorAll("[data-buyer-audit]").forEach((button) => button.addEventListener("click", () => openAudit(button.dataset.buyerAudit)));
    document.querySelectorAll("[data-buyer-inquiry]").forEach((button) => button.addEventListener("click", () => openInquiry(button.dataset.buyerInquiry)));
    document.querySelectorAll("[data-buyer-unwatch]").forEach((button) => button.addEventListener("click", async () => {
      await locked(button, `watch:${button.dataset.buyerUnwatch}`, async () => {
        try {
          await request(`/api/public/lots/${button.dataset.buyerUnwatch}/watchlist`, { method: "POST", body: JSON.stringify({ watching: false }) });
          await loadWorkspace();
        } catch (error) { setStatus(error.message, true); }
      });
    }));
    document.querySelectorAll("[data-proxy-save]").forEach((button) => button.addEventListener("click", () => {
      const key = button.dataset.proxySave;
      const input = document.querySelector(`[data-proxy-input="${CSS.escape(key)}"]`);
      const lot = state.data?.active_bids.find((item) => lotKey(item) === key);
      const max = displayToUsd(Number(input?.value));
      if (!lot || !Number.isFinite(max) || max <= Number(lot.current_bid)) {
        setStatus("The max proxy bid must be greater than the current highest bid.", true);
        return;
      }
      const ceilings = proxyCeilings();
      ceilings[key] = max;
      proxyDrafts.delete(key);
      writeLocal(PROXY_KEY, ceilings);
      setStatus(`Max bid reminder saved for ${lot.name}. It will not place bids automatically.`);
      renderActivity();
    }));
    document.querySelectorAll("[data-proxy-input]").forEach((input) => input.addEventListener("input", () => {
      const amount = displayToUsd(Number(input.value));
      if (input.value && Number.isFinite(amount) && amount > 0) proxyDrafts.set(input.dataset.proxyInput, amount);
      else proxyDrafts.delete(input.dataset.proxyInput);
    }));
  }

  function renderSavedSearches() {
    const searches = readLocal(SEARCH_KEY, [{
      id: "demo-sapphire-search",
      species: "Sapphire",
      origin: "Sri Lanka",
      sample: true
    }]);
    document.querySelector("#buyer-saved-searches").innerHTML = searches.length ? searches.map((search) => {
      const matching = state.publicLots.filter((lot) => {
        const species = `${lot.category} ${lot.name}`.toLowerCase();
        return (!search.species || species.includes(search.species.toLowerCase()))
          && (!search.origin || lot.origin.toLowerCase().includes(search.origin.toLowerCase()))
          && (!search.treatment || lot.treatment.toLowerCase().includes(search.treatment.toLowerCase()))
          && (!search.lab || `${lot.certificate_lab || ""} ${lot.certificate_number || ""}`.toLowerCase().includes(search.lab.toLowerCase()))
          && (!search.min_carat || Number(lot.carat_weight) >= Number(search.min_carat))
          && (!search.max_carat || Number(lot.carat_weight) <= Number(search.max_carat));
      });
      const criteria = [search.species, search.min_carat && `${search.min_carat}+ ct`, search.max_carat && `≤ ${search.max_carat} ct`, search.origin, search.treatment, search.lab].filter(Boolean).map(escapeHtml).join(" · ") || "All active gems";
      return `<article class="buyer-search-row"><div><strong>${search.sample ? "SAMPLE · " : ""}${criteria}</strong><small>${matching.length} matching active public lot${matching.length === 1 ? "" : "s"}</small></div><button type="button" class="buyer-quiet-action" data-delete-search="${escapeHtml(search.id)}">Remove</button></article>`;
    }).join("") : `<p class="buyer-inline-empty">No saved searches yet.</p>`;
    document.querySelectorAll("[data-delete-search]").forEach((button) => button.addEventListener("click", () => {
      writeLocal(SEARCH_KEY, searches.filter((search) => search.id !== button.dataset.deleteSearch));
      renderSavedSearches();
    }));
  }

  function orderStatus(lot) {
    const saved = readOrderSteps();
    return saved[lotKey(lot)] || "Payment Pending";
  }

  function readOrderSteps() {
    try {
      const value = JSON.parse(localStorage.getItem(scopedStorageKey(ORDER_KEY)) || "{}");
      return value && typeof value === "object" && !Array.isArray(value) ? value : {};
    } catch {
      return {};
    }
  }

  function renderOrders() {
    const wins = state.data?.won_lots || [];
    const saved = readOrderSteps();
    document.querySelector("#buyer-orders").innerHTML = wins.length ? wins.map((lot) => {
      const key = lotKey(lot);
      const stage = saved[key] || "Payment Pending";
      const stageIndex = ORDER_STEPS.indexOf(stage);
      const deadline = lot.payment_deadline ? new Date(lot.payment_deadline) : null;
      const deadlineText = deadline ? (deadline.getTime() < serverNow() ? "Payment deadline passed" : `Pay by ${deadline.toLocaleString()}`) : "";
      const next = ORDER_STEPS[Math.min(stageIndex + 1, ORDER_STEPS.length - 1)];
      const actionLabel = stage === "Insured Dispatch" ? "Confirm delivery" : stageIndex < ORDER_STEPS.length - 1 ? `Mark ${next}` : "Delivered";
      const steps = ORDER_STEPS.map((item, index) => `<span class="${index <= stageIndex ? "is-complete" : ""}">${item}</span>`).join("");
      return `<article class="buyer-order-card"><div class="buyer-order-heading"><div><span class="buyer-scope-label">${lot.scope === "channel" ? `PRIVATE · ${escapeHtml(lot.channel_name)}` : "PUBLIC AUCTION WIN"}</span><h3>${escapeHtml(lot.name)}</h3><small>${Number(lot.carat_weight).toFixed(2)} ct · ${escapeHtml(lot.origin)} · Won ${new Date(lot.ends_at).toLocaleDateString()}</small></div><span class="buyer-order-stage">${escapeHtml(stage)}</span></div>
        ${deadlineText ? `<p class="buyer-payment-deadline">${escapeHtml(deadlineText)}</p>` : ""}
        <div class="buyer-order-price"><span>Hammer price</span><strong>${money(lot.current_bid)}</strong></div><div class="buyer-order-steps">${steps}</div>
        ${stageIndex < ORDER_STEPS.length - 1 ? `<button type="button" class="button button-outline buyer-order-next" data-order-next="${key}">${actionLabel}</button>` : `<span class="buyer-delivered-label">✓ Delivery marked by you</span>`}
      </article>`;
    }).join("") : "";
    document.querySelector("#buyer-orders-empty").classList.toggle("is-hidden", wins.length > 0);
    document.querySelectorAll("[data-order-next]").forEach((button) => button.addEventListener("click", () => {
      const key = button.dataset.orderNext;
      const lot = wins.find((item) => lotKey(item) === key);
      if (!lot) return;
      const current = orderStatus(lot);
      const next = ORDER_STEPS[Math.min(ORDER_STEPS.indexOf(current) + 1, ORDER_STEPS.length - 1)];
      const statuses = readOrderSteps();
      statuses[key] = next;
      writeLocal(ORDER_KEY, statuses);
      renderOrders();
      renderVault();
      setStatus(`${lot.name}: ${next}.`);
    }));
  }

  function renderVault() {
    const wins = (state.data?.won_lots || []).filter((lot) => orderStatus(lot) === "Delivered");
    document.querySelector("#buyer-vault").innerHTML = wins.length ? wins.map((lot) => `<article class="buyer-vault-card"><div class="buyer-vault-mark">◇</div><div class="buyer-vault-content"><span>${escapeHtml(lot.category || "Gemstone")} · ${Number(lot.carat_weight).toFixed(2)} ct</span><h3>${escapeHtml(lot.name)}</h3><p>${escapeHtml(lot.origin)} · ${escapeHtml(lot.treatment)}</p><dl><div><dt>Lab</dt><dd>${escapeHtml(lot.certificate_lab || "Not recorded")}</dd></div><div><dt>Report no.</dt><dd>${escapeHtml(lot.certificate_number || "Not recorded")}</dd></div><div><dt>Purchase price</dt><dd>${money(lot.current_bid)}</dd></div></dl></div><button type="button" class="buyer-quiet-action" data-vault-invoice="${lotKey(lot)}">Invoice summary</button></article>`).join("") : "";
    document.querySelector("#buyer-vault-empty").classList.toggle("is-hidden", wins.length > 0);
    document.querySelectorAll("[data-vault-invoice]").forEach((button) => button.addEventListener("click", () => showSummary("Gem purchase summary", state.data.won_lots.find((lot) => lotKey(lot) === button.dataset.vaultInvoice))));
  }

  function renderBars(node, groups) {
    const max = Math.max(1, ...Array.from(groups.values()));
    node.innerHTML = groups.size ? Array.from(groups.entries()).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, value]) => `<div class="buyer-bar-row"><span>${escapeHtml(name)}</span><i><b style="width:${(value / max) * 100}%"></b></i><strong>${money(value)}</strong></div>`).join("") : `<p class="buyer-inline-empty">Completed purchases will populate this view.</p>`;
  }

  function renderAnalytics() {
    const rangeDays = { "7d": 7, "30d": 30, "90d": 90, "1y": 365 }[state.range];
    const cutoff = serverNow() - rangeDays * 86400000;
    const bids = (state.data?.active_bids || []).filter((lot) => new Date(lot.my_bid_at || lot.ends_at).getTime() >= cutoff);
    const wins = (state.data?.won_lots || []).filter((lot) => new Date(lot.ends_at).getTime() >= cutoff);
    const spend = wins.reduce((sum, lot) => sum + Number(lot.current_bid || 0), 0);
    const carats = wins.reduce((sum, lot) => sum + Number(lot.carat_weight || 0), 0);
    const ended = bids.filter((lot) => lot.is_ended);
    const winRate = ended.length ? Math.round((wins.length / ended.length) * 100) : 0;
    const stats = [
      ["Auction spend", money(spend), "Hammer prices"],
      ["Average / carat", money(carats ? spend / carats : 0), `${carats.toFixed(2)} ct acquired`],
      ["Auction win rate", `${winRate}%`, `${wins.length} wins / ${ended.length} ended lots`],
      ["Bids placed", (state.data?.bid_history || []).filter((bid) => new Date(bid.created_at).getTime() >= cutoff).length, "Server-recorded in period"]
    ];
    document.querySelector("#buyer-analytics-stats").innerHTML = stats.map(([title, value, note]) => `<article><span>${title}</span><strong>${value}</strong><small>${note}</small></article>`).join("");
    document.querySelectorAll("[data-buyer-range]").forEach((button) => button.classList.toggle("is-active", button.dataset.buyerRange === state.range));
    const categories = new Map();
    const origins = new Map();
    for (const lot of wins) {
      const category = `${lot.category || "Gemstone"} · ${/unheated|no heat/i.test(lot.treatment || "") ? "Unheated" : "Heated / treated"}`;
      categories.set(category, (categories.get(category) || 0) + Number(lot.current_bid || 0));
      origins.set(lot.origin || "Origin not recorded", (origins.get(lot.origin || "Origin not recorded") || 0) + Number(lot.current_bid || 0));
    }
    renderBars(document.querySelector("#buyer-category-breakdown"), categories);
    renderBars(document.querySelector("#buyer-origin-breakdown"), origins);
    const search = state.historySearch.toLowerCase();
    const history = (state.data?.bid_history || []).filter((bid) => new Date(bid.created_at).getTime() >= cutoff)
      .filter((bid) => `${bid.lot_name} ${bid.category} ${bid.origin} ${bid.treatment}`.toLowerCase().includes(search));
    document.querySelector("#buyer-history").innerHTML = history.length ? history.map((bid) => {
      const key = `${bid.scope}:${bid.lot_id}`;
      return `<article class="buyer-history-row"><div><strong>${escapeHtml(bid.lot_name)}</strong><small>${escapeHtml(bid.scope === "channel" ? "Private channel" : "Public marketplace")} · ${escapeHtml(bid.origin)} · ${escapeHtml(bid.treatment)}</small></div><strong>${money(bid.amount)}</strong><span>${bid.mode === "sealed" ? "Sealed bid" : "Open bid"}</span><time>${new Date(bid.created_at).toLocaleString()}</time><button type="button" class="buyer-quiet-action" data-buyer-audit="${key}">Audit</button></article>`;
    }).join("") : `<p class="buyer-inline-empty">No bid history matches this period and search.</p>`;
    document.querySelectorAll("#buyer-history [data-buyer-audit]").forEach((button) => button.addEventListener("click", () => openAudit(button.dataset.buyerAudit)));
  }

  function renderTrust() {
    if (!state.data?.account) {
      document.querySelector("#buyer-channels").innerHTML = "";
      return;
    }
    const channels = state.data.channels || { approved: [], pending: [] };
    const all = [...channels.approved.map((item) => ({ ...item, memberStatus: "Approved member" })), ...channels.pending.map((item) => ({ ...item, memberStatus: "Join request pending" }))];
    document.querySelector("#buyer-channels").innerHTML = all.length ? all.map((channel) => `<article class="buyer-channel-row"><div><span class="buyer-status-badge ${channel.memberStatus === "Approved member" ? "buyer-badge-winning" : "buyer-badge-sealed"}">${channel.memberStatus}</span><strong>${escapeHtml(channel.name)}</strong><small>${escapeHtml(channel.description || "Private group channel")}</small></div><div class="buyer-channel-actions"><button type="button" class="buyer-quiet-action" data-copy-invite="${escapeHtml(channel.invite_code || "")}">Copy invite</button>${channel.memberStatus === "Approved member" ? `<button type="button" class="buyer-quiet-action" data-open-buyer-channel="${channel.id}">Open channel</button>` : ""}</div></article>`).join("") : `<p class="buyer-inline-empty">No channel memberships or pending requests yet.</p>`;
    document.querySelectorAll("[data-copy-invite]").forEach((button) => button.addEventListener("click", async () => {
      if (!button.dataset.copyInvite) return;
      try {
        await navigator.clipboard.writeText(button.dataset.copyInvite);
        setStatus("Invite code copied.");
      } catch {
        window.prompt("Copy channel invite code", button.dataset.copyInvite);
      }
    }));
    document.querySelectorAll("[data-open-buyer-channel]").forEach((button) => button.addEventListener("click", () => {
      const params = new URLSearchParams(location.search);
      params.set("channel", button.dataset.openBuyerChannel);
      params.set("view", "private");
      history.replaceState(null, "", `/dashboard?${params}`);
      document.querySelector('[data-view="private"]').click();
    }));
  }

  function showSummary(title, lot = null) {
    const content = document.querySelector("#buyer-summary-content");
    document.querySelector("#buyer-summary-title").textContent = title;
    if (!lot) {
      const allWins = state.data?.won_lots || [];
      const wins = title.toLowerCase().includes("vault")
        ? allWins.filter((item) => orderStatus(item) === "Delivered")
        : allWins;
      const total = wins.reduce((sum, item) => sum + Number(item.current_bid || 0), 0);
      content.innerHTML = `<div><span>Auction wins</span><strong>${wins.length}</strong></div><div><span>Total hammer price</span><strong>${money(total)}</strong></div>`;
    } else {
      content.innerHTML = `<div><span>Gem</span><strong>${escapeHtml(lot.name)}</strong></div><div><span>Weight / origin</span><strong>${Number(lot.carat_weight).toFixed(2)} ct · ${escapeHtml(lot.origin)}</strong></div><div><span>Lab report</span><strong>${escapeHtml(lot.certificate_lab || "Not recorded")} · ${escapeHtml(lot.certificate_number || "No report number")}</strong></div><div><span>Hammer price</span><strong>${money(lot.current_bid)}</strong></div>`;
    }
    document.querySelector("#buyer-summary-dialog").showModal();
  }

  async function openAudit(key) {
    const [scope, idValue] = key.split(":");
    const lotId = Number(idValue);
    const lot = [...(state.data?.active_bids || []), ...(state.data?.watchlist || [])].find((item) => item.scope === scope && item.id === lotId);
    if (!lot) return;
    const list = document.querySelector("#buyer-audit-list");
    const status = document.querySelector("#buyer-audit-status");
    document.querySelector("#buyer-audit-title").textContent = `${lot.name} · bid audit`;
    status.textContent = "Loading server audit records…";
    status.classList.add("is-loading");
    status.setAttribute("aria-busy", "true");
    list.innerHTML = "";
    document.querySelector("#buyer-audit-dialog").showModal();
    const path = scope === "channel"
      ? `/api/channels/${lot.channel_id}/lots/${lotId}/audit`
      : `/api/public/lots/${lotId}/audit`;
    try {
      const records = await request(path);
      list.innerHTML = records.length ? records.map((record) => {
        const line = record.kind === "extension"
          ? `Closing time extended by ${record.extension_seconds} seconds`
          : record.mode === "sealed" ? "Sealed bid submitted (other bids remain private)"
            : `Open bid recorded · ${money(record.amount)}`;
        return `<li><span>${line}</span><time>${record.created_at ? new Date(record.created_at).toLocaleString() : ""}</time></li>`;
      }).join("") : `<li>No audit entries recorded.</li>`;
      status.textContent = `${records.length} server audit event${records.length === 1 ? "" : "s"}.`;
    } catch (error) {
      status.textContent = error.message;
    } finally {
      status.classList.remove("is-loading");
      status.setAttribute("aria-busy", "false");
    }
  }

  function openInquiry(key) {
    const [scope, idValue] = key.split(":");
    const lotId = Number(idValue);
    const lot = [...(state.data?.active_bids || []), ...(state.data?.watchlist || [])].find((item) => item.scope === scope && item.id === lotId);
    if (!lot) return;
    document.querySelector("#buyer-inquiry-form").dataset.scope = scope;
    document.querySelector("#buyer-inquiry-form").dataset.lotId = String(lotId);
    document.querySelector("#buyer-inquiry-form").dataset.channelId = lot.channel_id || "";
    document.querySelector("#buyer-inquiry-lot").textContent = `${lot.name} · ${scope === "channel" ? lot.channel_name : "Public marketplace"}`;
    document.querySelector("#buyer-inquiry-feedback").textContent = "";
    document.querySelector("#buyer-inquiry-dialog").showModal();
  }

  async function loadWorkspace(showLoader = false) {
    if (!verified()) {
      state.loading = false;
      state.data = null;
      state.realtimePrimed = false;
      setStatus("Sign in to load your bids, watchlist, and private memberships.", false);
      document.querySelector("#buyer-live-label").textContent = "Sign in to sync";
      document.querySelector("#buyer-signin").classList.remove("is-hidden");
      document.querySelector("#buyer-account-name").textContent = "Your vault";
      document.querySelector("#buyer-trust-summary").textContent = "Sign in to sync";
      document.querySelector("#buyer-verified-dot").classList.remove("is-verified");
      document.querySelector("#buyer-alert-count").textContent = "0";
      renderActivity();
      renderOrders();
      renderVault();
      renderTrust();
      renderAnalytics();
      request("/api/public/lots").then((lots) => {
        state.publicLots = lots;
        renderSavedSearches();
      }).catch((error) => {
        document.querySelector("#buyer-saved-searches").innerHTML = `<p class="buyer-inline-empty">${escapeHtml(error.message)}</p>`;
      });
      return;
    }
    if (state.loading) return;
    state.loading = true;
    const shouldShowLoader = showLoader && !document.querySelector("#buyer-workspace").classList.contains("is-hidden");
    if (shouldShowLoader) window.showDashboardLoader("Loading buyer workspace…");
    setStatus("");
    try {
      document.querySelector("#buyer-live-label").textContent = "Syncing buyer activity…";
      const [data, lots] = await Promise.all([request("/api/buyer/workspace"), request("/api/public/lots")]);
      if (!verified()) {
        setStatus("Sign in to load your bids, watchlist, and private memberships.");
        return;
      }
      state.data = data;
      state.publicLots = lots;
      const serverTime = new Date(data.server_time).getTime();
      if (Number.isFinite(serverTime)) state.serverOffset = serverTime - Date.now();
      document.querySelector("#buyer-account-name").textContent = data.account?.name || "Your vault";
      document.querySelector("#buyer-trust-summary").textContent = data.account?.is_verified ? "Account active" : "Sign-in required";
      document.querySelector("#buyer-verified-dot").classList.toggle("is-verified", Boolean(data.account?.is_verified));
      document.querySelector("#buyer-currency-note").textContent = localStorage.getItem("facet.currency") || "USD";
      document.querySelector("#buyer-live-label").textContent = "Live updates active";
      document.querySelector("#buyer-signin").classList.add("is-hidden");
      setStatus("");
      renderActivity();
      renderOrders();
      renderVault();
      renderTrust();
      renderAnalytics();
      refreshBuyerAlerts();
      if (!state.realtimePrimed && window.primeBuyerRealtime) {
        await window.primeBuyerRealtime();
        state.realtimePrimed = true;
      }
    } catch (error) {
      document.querySelector("#buyer-live-label").textContent = "Reconnect to load";
      setStatus(error.message, true);
    } finally {
      state.loading = false;
      if (shouldShowLoader) window.hideDashboardLoader();
    }
  }

  async function refreshBuyerAlerts() {
    if (!verified()) {
      document.querySelector("#buyer-alert-count").textContent = "0";
      return;
    }
    try {
      const result = await request("/api/notifications?role=buyer&limit=1");
      document.querySelector("#buyer-alert-count").textContent = result.unread_by_role?.buyer || 0;
    } catch {
      document.querySelector("#buyer-alert-count").textContent = "—";
    }
  }

  document.querySelectorAll("[data-buyer-section]").forEach((button) => button.addEventListener("click", () => setSection(button.dataset.buyerSection)));
  document.querySelectorAll("[data-buyer-list]").forEach((button) => button.addEventListener("click", () => {
    state.activeList = button.dataset.buyerList;
    renderActivity();
  }));
  document.querySelector("#buyer-refresh").addEventListener("click", () => loadWorkspace(true));
  document.querySelector("#buyer-notifications").addEventListener("click", () => {
    if (!verified()) return document.querySelector("#auth-open").click();
    document.querySelector('[data-notification-role="buyer"]').click();
    document.querySelector("#notification-open").click();
  });
  document.querySelector("#buyer-signin").addEventListener("click", () => document.querySelector("#auth-open").click());
  document.querySelector("#buyer-search-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const search = {
      id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
      species: String(data.get("species")).trim(),
      min_carat: String(data.get("min_carat")).trim(),
      max_carat: String(data.get("max_carat")).trim(),
      origin: String(data.get("origin")).trim(),
      treatment: String(data.get("treatment")).trim(),
      lab: String(data.get("lab")).trim()
    };
    if (search.min_carat && search.max_carat && Number(search.min_carat) > Number(search.max_carat)) {
      setStatus("Minimum carat weight must not exceed the maximum.", true);
      return;
    }
    const searches = readLocal(SEARCH_KEY, []);
    searches.unshift(search);
    writeLocal(SEARCH_KEY, searches.slice(0, 20));
    form.reset();
    renderSavedSearches();
  });
  document.querySelector("#buyer-join-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!verified()) return document.querySelector("#auth-open").click();
    const form = event.currentTarget;
    const button = form.querySelector("button[type=submit]");
    await locked(button, "join-channel", async () => {
      try {
        const result = await request("/api/channels/join", { method: "POST", body: JSON.stringify({ invite_code: form.elements.invite_code.value.trim() }) });
        document.querySelector("#buyer-join-message").textContent = result.message || "Join request submitted.";
        form.reset();
        state.realtimePrimed = false;
        await loadWorkspace();
      } catch (error) {
        document.querySelector("#buyer-join-message").textContent = error.message;
      }
    });
  });
  document.querySelector("#buyer-inquiry-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!verified()) return document.querySelector("#auth-open").click();
    const form = event.currentTarget;
    const button = form.querySelector("button[type=submit]");
    await locked(button, `inquiry:${form.dataset.scope}:${form.dataset.lotId}`, async () => {
      const scope = form.dataset.scope;
      const path = scope === "channel"
        ? `/api/channels/${form.dataset.channelId}/lots/${form.dataset.lotId}/inquiries`
        : `/api/public/lots/${form.dataset.lotId}/inquiries`;
      try {
        const result = await request(path, { method: "POST", body: JSON.stringify({ message: form.elements.message.value.trim() }) });
        document.querySelector("#buyer-inquiry-feedback").textContent = result.message || "Inspection request sent.";
        form.reset();
      } catch (error) {
        document.querySelector("#buyer-inquiry-feedback").textContent = error.message;
      }
    });
  });
  document.querySelector("#buyer-order-summary").addEventListener("click", () => showSummary("Buyer order summary"));
  document.querySelector("#buyer-vault-summary").addEventListener("click", () => showSummary("Digital vault summary"));
  document.querySelectorAll("[data-buyer-close]").forEach((button) => button.addEventListener("click", () => document.querySelector(`#${button.dataset.buyerClose}`).close()));
  document.querySelectorAll(".buyer-dialog").forEach((dialog) => dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  }));
  document.querySelectorAll("[data-buyer-range]").forEach((button) => button.addEventListener("click", () => {
    state.range = button.dataset.buyerRange;
    renderAnalytics();
  }));
  document.querySelector("#buyer-history-search").addEventListener("input", (event) => {
    state.historySearch = event.target.value.trim();
    renderAnalytics();
  });

  window.loadBuyerWorkspace = () => loadWorkspace(true);
  window.refreshBuyerAlerts = refreshBuyerAlerts;
  window.refreshBuyerWorkspace = () => {
    if (!document.querySelector("#buyer-workspace").classList.contains("is-hidden")) loadWorkspace();
  };
  window.renderBuyerWorkspace = () => {
    document.querySelector("#buyer-currency-note").textContent = localStorage.getItem("facet.currency") || "USD";
    renderActivity();
    renderOrders();
    renderVault();
    renderAnalytics();
  };

  window.setInterval(() => {
    if (!document.querySelector("#buyer-workspace").classList.contains("is-hidden")) {
      document.querySelectorAll("[data-buyer-countdown]").forEach((node) => {
        const lot = state.data?.active_bids.find((item) => lotKey(item) === node.dataset.buyerCountdown);
        if (lot) node.textContent = countdown(lot.ends_at);
      });
    }
  }, 1000);
  window.setInterval(() => {
    if (document.visibilityState === "visible" && !document.querySelector("#buyer-workspace").classList.contains("is-hidden")) loadWorkspace();
  }, 30000);

  document.querySelectorAll("[data-view='public']").forEach((button) => button.addEventListener("click", () => {
    document.querySelector("#public-market").scrollIntoView({ behavior: "smooth", block: "start" });
  }));
})();
