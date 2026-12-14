const API_BASE = "";
const REFRESH_KEY = "facet.refreshToken";

async function refreshAccessToken() {
  const refreshToken = localStorage.getItem(REFRESH_KEY);
  if (!refreshToken) return null;

  const response = await fetch(`${API_BASE}/api/auth/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refresh_token: refreshToken })
  });
  if (!response.ok) {
    localStorage.removeItem("facet.accessToken");
    localStorage.removeItem(REFRESH_KEY);
    return null;
  }

  const session = await response.json();
  localStorage.setItem("facet.accessToken", session.access_token);
  localStorage.setItem(REFRESH_KEY, session.refresh_token);
  return session.access_token;
}

function apiErrorDetail(payload, response) {
  if (Array.isArray(payload?.detail)) {
    return payload.detail.map((item) => {
      const location = Array.isArray(item.loc) ? item.loc.slice(1).join(".") : "";
      return `${location ? `${location}: ` : ""}${item.msg || "Invalid value."}`;
    }).join("; ");
  }
  if (typeof payload?.detail === "string") return payload.detail;
  if (payload?.message) return payload.message;
  return response.statusText || "The API could not complete the request.";
}

async function apiFetchJson(path, options = {}) {
  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, options);
  } catch (error) {
    if (error?.name === "TypeError") {
      throw new Error(`Network error (TypeError: Failed to fetch) while contacting ${window.location.origin}. Verify the Next.js server is running.`);
    }
    throw error;
  }

  if (response.status === 401 && path !== "/api/auth/refresh") {
    const refreshedToken = await refreshAccessToken();
    if (refreshedToken) {
      const headers = new Headers(options.headers || {});
      headers.set("Authorization", `Bearer ${refreshedToken}`);
      response = await fetch(`${API_BASE}${path}`, { ...options, headers });
    }
  }

  let payload = {};
  try { payload = await response.json(); } catch {}
  if (!response.ok) {
    if (response.status === 429) throw new Error(apiErrorDetail(payload, response));
    const category = response.status === 422
      ? "validation error"
      : response.status >= 500 ? "server error" : "request error";
    throw new Error(`HTTP ${response.status} ${category}: ${apiErrorDetail(payload, response)}`);
  }
  return payload;
}
