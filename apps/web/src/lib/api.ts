import axios from "axios";
import { useAuthStore } from "@/store";

export function getApiBaseUrl(): string {
  if (process.env.NEXT_PUBLIC_API_URL) {
    return process.env.NEXT_PUBLIC_API_URL.replace(/\/$/, "");
  }
  if (typeof window !== "undefined" && window.location.hostname) {
    const isLocal = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
    if (isLocal) {
      return `http://${window.location.hostname}:3002/v1`;
    }
    const protocol = window.location.protocol;
    return `${protocol}//${window.location.host}/v1`;
  }
  return "http://127.0.0.1:3002/v1";
}

export function getSocketBaseUrl(): string {
  if (process.env.NEXT_PUBLIC_WS_URL) {
    return process.env.NEXT_PUBLIC_WS_URL.replace(/\/$/, "");
  }
  if (process.env.NEXT_PUBLIC_API_URL) {
    return process.env.NEXT_PUBLIC_API_URL.replace(/\/v1\/?$/, "").replace(/\/$/, "");
  }
  if (typeof window !== "undefined" && window.location.hostname) {
    const isLocal = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
    if (isLocal) {
      return `http://${window.location.hostname}:3002`;
    }
    const protocol = window.location.protocol;
    return `${protocol}//${window.location.host}`;
  }
  return "http://127.0.0.1:3002";
}

export const api = axios.create({
  baseURL: getApiBaseUrl(),
  withCredentials: true,
  timeout: 15000,
  headers: { "Content-Type": "application/json" },
});

// Mutex to prevent multiple concurrent refresh calls
let isRefreshing = false;
let refreshPromise: Promise<string | null> | null = null;

export function handleForceLogout() {
  if (typeof window !== "undefined") {
    localStorage.removeItem("accessToken");
    localStorage.removeItem("refreshToken");
    try {
      useAuthStore.getState().clearAuth();
    } catch {}
    if (!window.location.pathname.includes("/login")) {
      window.location.href = "/login";
    }
  }
}

export async function requestTokenRefresh(): Promise<string | null> {
  if (typeof window === "undefined") return null;

  const refreshToken = localStorage.getItem("refreshToken");
  if (!refreshToken) {
    handleForceLogout();
    return null;
  }

  // If another request is currently refreshing the token, await the exact same promise
  if (isRefreshing && refreshPromise) {
    return refreshPromise;
  }

  isRefreshing = true;
  refreshPromise = (async () => {
    try {
      const { data } = await axios.post(
        `${getApiBaseUrl()}/auth/refresh`,
        { refreshToken },
        { withCredentials: true }
      );

      const newAccess = data?.data?.accessToken;
      const newRefresh = data?.data?.refreshToken;
      const user = data?.data?.user;

      if (!newAccess) {
        throw new Error("No access token returned from refresh");
      }

      localStorage.setItem("accessToken", newAccess);
      if (newRefresh) localStorage.setItem("refreshToken", newRefresh);

      if (user) {
        try {
          useAuthStore.getState().setAuth(user, newAccess, newRefresh || refreshToken);
        } catch {}
      }

      return newAccess;
    } catch (err: any) {
      const status = err?.response?.status;
      // Only force logout if the server explicitly rejected the refresh token (401 or 403)
      // Never log out on network disconnects, aborted requests, or 5xx server errors
      if (status === 401 || status === 403) {
        handleForceLogout();
      }
      throw err;
    } finally {
      isRefreshing = false;
      refreshPromise = null;
    }
  })();

  return refreshPromise;
}

// Request interceptor — attach JWT
api.interceptors.request.use((config) => {
  if (typeof window !== "undefined") {
    if (!process.env.NEXT_PUBLIC_API_URL && config.baseURL?.includes("127.0.0.1")) {
      config.baseURL = getApiBaseUrl();
    }
    const token = localStorage.getItem("accessToken");
    if (token) config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// Response interceptor — handle 401 with synchronized single-flight token refresh
api.interceptors.response.use(
  (res) => res,
  async (error) => {
    const original = error.config;
    if (
      error.response?.status === 401 &&
      original &&
      !original._retry &&
      !original.url?.includes("/auth/refresh") &&
      !original.url?.includes("/auth/login") &&
      !original.url?.includes("/auth/register")
    ) {
      original._retry = true;
      try {
        const newAccess = await requestTokenRefresh();
        if (newAccess) {
          original.headers.Authorization = `Bearer ${newAccess}`;
          return api(original);
        }
      } catch (refreshErr) {
        return Promise.reject(refreshErr);
      }
    }
    return Promise.reject(error);
  }
);


// ─── Auth ─────────────────────────────────────────────────────────────────────
export const authApi = {
  login: (data: { email: string; password: string; totpCode?: string }) =>
    api.post("/auth/login", data),
  register: (data: { email: string; password: string; name: string }) =>
    api.post("/auth/register", data),
  refresh: (refreshToken: string) =>
    api.post("/auth/refresh", { refreshToken }),
  logout: () => {
    const refreshToken = typeof window !== "undefined" ? localStorage.getItem("refreshToken") : null;
    return api.post("/auth/logout", { refreshToken });
  },
  setup2fa: () => api.post("/auth/2fa/setup"),
  verify2fa: (code: string) => api.post("/auth/2fa/verify", { code }),
  disable2fa: () => api.post("/auth/2fa/disable"),
  forgotPassword: (email: string) => api.post("/auth/forgot-password", { email }),
  resetPassword: (data: { token: string; newPassword: string }) => api.post("/auth/reset-password", data),
};

// ─── Users ───────────────────────────────────────────────────────────────────
export const userApi = {
  updateProfile: (data: { email?: string; name?: string }) =>
    api.patch("/users/profile", data),
  changePassword: (data: { currentPassword: string; newPassword: string }) =>
    api.post("/users/change-password", data),
};

// ─── Strategies ───────────────────────────────────────────────────────────────
export const strategyApi = {
  list: () => api.get("/strategies"),
  get: (id: string) => api.get(`/strategies/${id}`),
  create: (data: unknown) => api.post("/strategies", data),
  update: (id: string, data: unknown) => api.patch(`/strategies/${id}`, data),
  delete: (id: string) => api.delete(`/strategies/${id}`),
  start: (id: string) => api.post(`/strategies/${id}/start`),
  stop: (id: string) => api.post(`/strategies/${id}/stop`),
  squareOff: (id: string) => api.post(`/strategies/${id}/square-off`),
  status: (id: string) => api.get(`/strategies/${id}/status`),
  executions: (id: string) => api.get(`/strategies/${id}/executions`),
  setAutoStart: (id: string, autoStart: boolean) =>
    api.patch(`/strategies/${id}/auto-start`, { autoStart }),
};

// ─── Brokers ──────────────────────────────────────────────────────────────────
export const brokerApi = {
  list: () => api.get("/brokers"),
  connect: (data: unknown) => api.post("/brokers/connect", data),
  disconnect: (id: string) => api.delete(`/brokers/${id}`),
  setSession: (id: string, requestToken: string, state?: string) => api.post(`/brokers/${id}/session`, { requestToken, state }),
  loginUrl: (id: string) => api.get(`/brokers/${id}/login-url`),
  positions: (id: string) => api.get(`/brokers/${id}/positions`),
  holdings: (id: string) => api.get(`/brokers/${id}/holdings`),
  margins: (id: string) => api.get(`/brokers/${id}/margins`),
  orders: (id: string) => api.get(`/brokers/${id}/orders`),
  /** `idempotencyKey` makes a retry or double click return the first result instead of a second order. */
  placeOrder: (id: string, data: unknown, idempotencyKey?: string) =>
    api.post(`/brokers/${id}/orders`, data, idempotencyKey ? { headers: { "Idempotency-Key": idempotencyKey } } : undefined),
  placeGtt: (id: string, data: unknown) => api.post(`/brokers/${id}/gtt`, data),
  /** Requests cancellation at an owned account; order_update supplies the final broker status. */
  cancelOrder: (id: string, orderId: string) => api.delete(`/brokers/${id}/orders/${orderId}`),
  tickSize: (id: string, symbol: string, exchange: string) =>
    api.get(`/brokers/${id}/tick-size`, { params: { symbol, exchange } }),
  updateStaticIp: (
    id: string,
    data: { assignedStaticIp?: string; proxyUrl?: string; staticIpLabel?: string; clear?: boolean }
  ) => api.patch(`/brokers/${id}/static-ip`, data),
  testStaticIp: (id: string, proxyUrl?: string) =>
    api.post(`/brokers/${id}/test-static-ip`, { proxyUrl }),
};

// ─── Market Data ──────────────────────────────────────────────────────────────
export const marketApi = {
  marketOverview: () => api.get("/market/overview"),
  session: () => api.get("/market/session"),
  livePrices: () => api.get("/market/live-prices"),
  movers: () => api.get("/market/movers"),
  getOhlStocks: (params?: { universe?: string; tolerance?: number | string; filter?: string }) =>
    api.get("/market/ohl-stocks", { params }),
  /** Live In-Play Confluence Radar (ORB + OI) and Missed/Secondary FADE setups. */
  getInPlayRadar: () => api.get("/market/in-play-radar"),
  executeInPlayRadar: (data: {
    symbol: string;
    side: "BUY" | "SELL";
    riskRs: number;
    stopLoss: number;
    targetR?: number;
    brokerAccountId?: string;
  }) => api.post("/market/in-play-radar/execute", data),
  /** Live futures OI build-up of every F&O stock, refreshed by the server once a minute. */
  getOiBuildup: () => api.get("/market/oi-buildup"),
  /** F&O stocks at or near an unbroken order block; candles rescanned every 15 min, prices each minute. */
  getOrderBlocks: () => api.get("/market/order-blocks"),
  getOrderBlockChart: (symbol: string, tf: "5m" | "15m" | "day") =>
    api.get(`/market/order-blocks/chart/${encodeURIComponent(symbol)}`, { params: { tf } }),
  candles: (params: {
    symbol: string; exchange: string; interval: string; from: string; to: string;
  }) => api.get("/market/candles", { params }),
  quote: (symbol: string) => api.get(`/market/quote/${symbol}`),
  search: (q: string, accountId?: string | null) => api.get("/market/search", { params: { q, accountId } }),
  searchInstruments: (q: string, accountId?: string | null) => api.get("/market/search", { params: { q, accountId } }),
  getLotSize: (symbol: string, accountId?: string | null) => api.get("/market/lot-size", { params: { symbol, accountId } }),
  addToWatchlist: (symbol: string, exchange: string = 'NSE') => api.post("/market/watchlist", { symbol, exchange }),
  removeFromWatchlist: (symbol: string, exchange: string = 'NSE') => api.delete("/market/watchlist", { params: { symbol, exchange } }),
};

// ─── Orders & P&L Ledger ────────────────────────────────────────────────────────
export const orderApi = {
  list: (params?: { limit?: number; page?: number }) =>
    api.get("/orders", { params }),
  sync: () => api.post("/orders/sync"),
  dayPnl: () => api.get("/orders/day-pnl"),
  ledger: (params?: {
    month?: number;
    year?: number;
    page?: number;
    pageSize?: number;
    status?: "ALL" | "PROFIT" | "LOSS";
    segment?: "ALL" | "EQUITY" | "FNO";
    date?: string;
    from?: string;
    to?: string;
    q?: string;
  }) =>
    api.get("/orders/ledger", { params }),
};

export const swingApi = {
  run: () => api.post("/swing-scanner/run"),
  last: (params?: { page?: number; pageSize?: number; pattern?: string; sortBy?: string }) =>
    api.get("/swing-scanner/last", { params }),
  /** Daily bars for the chart view. `v` = the scan's scannedAt, so a new scan skips the browser cache. */
  chart: async (symbol: string, v?: string | null): Promise<SwingChartData> =>
    (await api.get(`/swing-scanner/chart/${encodeURIComponent(symbol)}`, { params: v ? { v } : undefined })).data.data,
};

/** GET /swing-scanner/chart/:symbol. Bars are columns; `t` is the IST trading day as UTC-midnight epoch seconds. */
export interface SwingChartData {
  symbol: string;
  asOf: string;
  rsRating: number | null;
  bases: { pattern: string; direction: "LONG" | "SHORT"; from: number; high: number; low: number }[];
  bars: { t: number[]; o: number[]; h: number[]; l: number[]; c: number[]; v: number[] };
}

// ─── Admin ────────────────────────────────────────────────────────────────────
export const adminApi = {
  listUsers: () => api.get("/admin/users"),
  createUser: (data: { email: string; name: string; password?: string; role?: "ADMIN" | "USER" }) =>
    api.post("/admin/users", data),
  updateStatus: (userId: string, isActive: boolean) =>
    api.patch(`/admin/users/${userId}/status`, { isActive }),
  updateRole: (userId: string, role: "ADMIN" | "USER") =>
    api.patch(`/admin/users/${userId}/role`, { role }),
  updateSubscription: (
    userId: string,
    data: {
      plan: "FREE" | "PAPER" | "SINGLE_STRATEGY" | "PRO" | "ELITE" | "UNLIMITED";
      status?: "ACTIVE" | "TRIAL" | "EXPIRED" | "CANCELLED";
      billingCycle?: "MONTHLY" | "QUARTERLY" | "ANNUAL";
      durationDays?: number;
      expiresAt?: string | null;
      maxLiveStrategies?: number;
      allowAllStrategies?: boolean;
      allowedStrategies?: string[];
      allowedPages?: string[];
      allowLiveTrading?: boolean;
      allowScanners?: boolean;
      notes?: string | null;
      staticIpMode?: "NONE" | "DEDICATED_MANAGED" | "BYO_PROXY" | "SERVER_DIRECT";
      assignedStaticIp?: string | null;
      proxyUrl?: string | null;
      staticIpLabel?: string | null;
    }
  ) => api.patch(`/admin/users/${userId}/subscription`, data),
  testProxy: (data: { proxyUrl?: string; userId?: string }) =>
    api.post("/admin/proxy/test", data),
  getUserActivity: (userId: string) => api.get(`/admin/users/${userId}/activity`),
  revokeSingleSession: (sessionId: string) => api.delete(`/admin/sessions/${sessionId}`),
  resetPassword: (userId: string, newPassword?: string) =>
    api.post(`/admin/users/${userId}/reset-password`, { newPassword }),
  revokeSessions: (userId: string) =>
    api.post(`/admin/users/${userId}/revoke-sessions`),
  deleteUser: (userId: string) =>
    api.delete(`/admin/users/${userId}`),
};

// ─── Subscription & Policies ──────────────────────────────────────────────────
export const subscriptionApi = {
  plans: () => api.get("/subscription/plans"),
  me: () => api.get("/subscription/me"),
  acknowledgeRisk: () => api.post("/subscription/acknowledge-risk"),
};

// ─── Risk Management System (RMS) ─────────────────────────────────────────────
export const riskApi = {
  getStatus: () => api.get("/risk/status"),
  triggerKillSwitch: (reason?: string) => api.post("/risk/kill-switch", { reason }),
  resetKillSwitch: () => api.post("/risk/reset-kill-switch"),
  updateSettings: (dto: { maxDailyLoss?: number; maxOrderValue?: number; maxOrderQty?: number }) =>
    api.patch("/risk/settings", dto),
  checkBrokerHealth: () => api.get("/risk/broker-health"),
  orderLimits: (symbol?: string, exchange?: string) => api.get("/risk/order-limits", { params: { symbol, exchange } }),
};



