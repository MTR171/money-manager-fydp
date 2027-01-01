import axios from 'axios';
import {
    isManualOffline,
    isHardOffline,
    setBackendReachable,
    registerHealthCheck,
} from '../services/offlineSyncService';

// ── Dynamic Backend URL Resolution (Multi-Device LAN, Mobile & Cloud) ─────────
const resolveApiBaseUrl = () => {
    const envUrl = (import.meta.env.VITE_API_URL || '').trim();
    const isLoopbackEnv = !envUrl ||
        envUrl.includes('localhost') ||
        envUrl.includes('127.0.0.1') ||
        envUrl.includes('0.0.0.0');

    // 1. If an explicit non-local cloud/tunnel backend URL is configured, use it
    if (envUrl && !isLoopbackEnv) {
        return envUrl.replace(/\/+$/, '');
    }

    // 2. Dynamically resolve based on current browser hostname
    if (typeof window !== 'undefined' && window.location) {
        const protocol = window.location.protocol || 'http:';
        const hostname = window.location.hostname;
        const port = window.location.port;

        // When served by Vite dev (5173) or Vite preview (4173) on localhost/127.0.0.1,
        // use same-origin so Vite proxies /api -> http://127.0.0.1:8000 with zero CORS/IPv6 delay
        if ((hostname === 'localhost' || hostname === '127.0.0.1') && (port === '5173' || port === '4173')) {
            return window.location.origin;
        }

        const isLocalOrLan =
            hostname === 'localhost' ||
            hostname === '127.0.0.1' ||
            hostname.startsWith('192.168.') ||
            hostname.startsWith('10.') ||
            /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(hostname) ||
            hostname.endsWith('.local');

        if (isLocalOrLan) {
            const safeHost = hostname === 'localhost' ? '127.0.0.1' : hostname;
            return `http://${safeHost}:8000`;
        }

        if (import.meta.env.VITE_PROD_API_URL) {
            return import.meta.env.VITE_PROD_API_URL.replace(/\/+$/, '');
        }
        if (protocol === 'https:') {
            return window.location.origin;
        }
        return `${protocol}//${hostname}:8000`;
    }

    return '';
};

export const API_BASE_URL = resolveApiBaseUrl();

const isLocalHostOrLan =
    typeof window !== 'undefined' &&
    window.location &&
    (window.location.hostname === 'localhost' ||
        window.location.hostname === '127.0.0.1' ||
        window.location.hostname.startsWith('192.168.') ||
        window.location.hostname.startsWith('10.'));

const apiClient = axios.create({
    baseURL: API_BASE_URL,
    headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': '1',
    },
    timeout: isLocalHostOrLan ? 15000 : 75000,
});

export const checkBackendHealth = async () => {
    if (isHardOffline()) return false;
    try {
        const res = await axios.get(`${API_BASE_URL}/health`, {
            timeout: isLocalHostOrLan ? 5000 : 30000,
            headers: { 'ngrok-skip-browser-warning': '1' },
        });
        if (res && res.status === 200) {
            setBackendReachable(true);
            return true;
        }
    } catch {
        // ignore probe error
    }
    return false;
};

registerHealthCheck(checkBackendHealth);

export const getCurrentUserEmail = () => {
    try {
        const u = JSON.parse(localStorage.getItem('user') || 'null');
        return u && u.email ? String(u.email).trim().toLowerCase() : 'guest';
    } catch {
        return 'guest';
    }
};

const getCacheKey = (config) => {
    const url = (config && config.url) || '';
    const scope = getCurrentUserEmail();
    let paramsStr = '';
    if (config && config.params) {
        try {
            paramsStr = JSON.stringify(config.params);
        } catch {
            paramsStr = '';
        }
    }
    return `mm_http_cache:${scope}:${url}:${paramsStr}`;
};

export const readCachedResponse = (configOrUrl, params) => {
    try {
        const cfg = typeof configOrUrl === 'string' ? { url: configOrUrl, params } : configOrUrl;
        const raw = localStorage.getItem(getCacheKey(cfg));
        if (raw !== null) {
            return JSON.parse(raw);
        }
        // Fallback read from legacy unscoped key if present
        if (cfg && !params && cfg.url) {
            const legacyRaw = localStorage.getItem(`mm_http_cache:${cfg.url}:`);
            if (legacyRaw !== null) return JSON.parse(legacyRaw);
        }
    } catch {
        // ignore cache parse errors
    }
    return undefined;
};

export const writeCachedResponse = (configOrUrl, dataOrParams, maybeData) => {
    try {
        const cfg = typeof configOrUrl === 'string' ? { url: configOrUrl, params: maybeData !== undefined ? dataOrParams : undefined } : configOrUrl;
        const payload = maybeData !== undefined ? maybeData : dataOrParams;
        localStorage.setItem(getCacheKey(cfg), JSON.stringify(payload));
    } catch {
        // ignore quota errors
    }
};

export const clearUserHttpCaches = () => {
    try {
        const prefix = `mm_http_cache:${getCurrentUserEmail()}:`;
        const keysToRemove = [];
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && (k.startsWith(prefix) || k.startsWith('mm_http_cache:/'))) {
                keysToRemove.push(k);
            }
        }
        keysToRemove.forEach(k => localStorage.removeItem(k));
        localStorage.removeItem('mm_transactions_cache');
    } catch {
        // ignore storage errors
    }
};

export const updateCachedTransactions = (updater) => {
    try {
        const txPrefix = `mm_http_cache:${getCurrentUserEmail()}:/api/transactions/`;
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && key.startsWith(txPrefix)) {
                const current = JSON.parse(localStorage.getItem(key) || '[]');
                if (Array.isArray(current)) {
                    localStorage.setItem(key, JSON.stringify(updater(current)));
                }
            }
        }
    } catch {
        // ignore storage errors
    }
};

export const updateCachedDashboard = (tx, direction = 1) => {
    try {
        const scope = getCurrentUserEmail();
        let updatedDash = null;
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (!key || !key.startsWith(`mm_http_cache:${scope}:/api/analytics/dashboard`)) continue;
            const raw = localStorage.getItem(key);
            if (!raw) continue;
            const dash = JSON.parse(raw);
            if (!dash || !dash.current_month) continue;
            const amt = (Number(tx.amount) || 0) * direction;
            if (tx.type === 'income') {
                dash.current_month.total_income = Math.max(0, (Number(dash.current_month.total_income) || 0) + amt);
            } else {
                const prevExp = dash.current_month.total_expense !== undefined
                    ? Number(dash.current_month.total_expense)
                    : Number(dash.current_month.total_expenses || 0);
                const nextExp = Math.max(0, prevExp + amt);
                if (dash.current_month.total_expense !== undefined) dash.current_month.total_expense = nextExp;
                dash.current_month.total_expenses = nextExp;
                if (Array.isArray(dash.category_breakdown)) {
                    const idx = dash.category_breakdown.findIndex(c => c.category === tx.category);
                    if (idx >= 0) {
                        dash.category_breakdown[idx].amount = Math.max(0, (Number(dash.category_breakdown[idx].amount) || 0) + amt);
                    } else if (amt > 0) {
                        dash.category_breakdown.push({ category: tx.category, amount: amt, percentage: 0 });
                    }
                }
            }
            const expNow = dash.current_month.total_expense !== undefined
                ? Number(dash.current_month.total_expense)
                : Number(dash.current_month.total_expenses || 0);
            dash.current_month.net_balance = (Number(dash.current_month.total_income) || 0) - expNow;
            dash.current_month.transaction_count = Math.max(0, (Number(dash.current_month.transaction_count) || 0) + direction);
            localStorage.setItem(key, JSON.stringify(dash));
            if (key.endsWith('dashboard-summary:')) updatedDash = dash;
        }
        return updatedDash;
    } catch {
        return null;
    }
};

// ── Request interceptor: attach JWT Bearer token & respect explicit offline mode ─
apiClient.interceptors.request.use(
    (config) => {
        const token = localStorage.getItem('access_token');
        if (token) {
            config.headers.Authorization = `Bearer ${token}`;
        }

        const browserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
        if (browserOffline || isManualOffline()) {
            const method = (config.method || 'get').toLowerCase();
            if (method === 'get') {
                const cached = readCachedResponse(config);
                if (cached !== undefined) {
                    config.adapter = async () => ({
                        data: cached,
                        status: 200,
                        statusText: 'OK (Offline Cache)',
                        headers: {},
                        config,
                        _fromOfflineCache: true,
                    });
                    return config;
                }
            }
            config.adapter = async () => {
                const offlineErr = new Error('Offline mode active');
                offlineErr.config = config;
                offlineErr.isOfflineError = true;
                throw offlineErr;
            };
        }
        return config;
    },
    (error) => Promise.reject(error),
);

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// ── Response interceptor: Cache GETs, Proxy/Cloud Recovery & Offline Resilience ─
apiClient.interceptors.response.use(
    (response) => {
        if (!response._fromOfflineCache) {
            setBackendReachable(true);
            const method = ((response.config && response.config.method) || 'get').toLowerCase();
            if (method === 'get' && response.status === 200) {
                writeCachedResponse(response.config, response.data);
            }
        }
        return response;
    },
    async (error) => {
        // Never mark offline when a request was intentionally canceled by the client
        if (axios.isCancel(error) || (error && error.code === 'ERR_CANCELED')) {
            return Promise.reject(error);
        }

        const originalRequest = error && error.config;
        if (!originalRequest) {
            return Promise.reject(error);
        }

        // Only gateway down / Vite proxy down (502/503/504) counts as backend unreachable;
        // normal HTTP 500 or explicit FastAPI JSON error responses (e.g. /api/ai/*) are NOT offline disconnects
        const status = error.response && error.response.status;
        const reqUrl = (originalRequest && originalRequest.url) || '';
        const hasFastApiDetail = Boolean(error.response && error.response.data && error.response.data.detail);
        const isProxyDownError =
            (status === 502 || status === 503 || status === 504) &&
            !hasFastApiDetail &&
            !reqUrl.includes('/api/ai/');
        const isNetworkUnreachable = !error.response || error.isOfflineError || isProxyDownError;

        // 1. Local/LAN Fallback: switch cleanly between Vite proxy (origin) and direct :8000
        if (
            isNetworkUnreachable &&
            !error.isOfflineError &&
            !originalRequest._proxyFallback &&
            typeof window !== 'undefined' &&
            window.location &&
            isLocalHostOrLan
        ) {
            originalRequest._proxyFallback = true;
            const currentBase = originalRequest.baseURL || API_BASE_URL;
            const safeHost = window.location.hostname === 'localhost' ? '127.0.0.1' : window.location.hostname;
            if (currentBase.includes(':8000') && window.location.port !== '8000') {
                originalRequest.baseURL = window.location.origin;
                return apiClient(originalRequest);
            }
            if (currentBase === window.location.origin && window.location.port !== '8000') {
                originalRequest.baseURL = `http://${safeHost}:8000`;
                return apiClient(originalRequest);
            }
        }

        // 2. Render Cloud Cold-Start Retries (never retry /api/ai/* calls to avoid multi-minute AI hangs)
        const retryCount = originalRequest._retryCount || 0;
        if (
            isNetworkUnreachable &&
            !reqUrl.includes('/api/ai/') &&
            !error.isOfflineError &&
            !isLocalHostOrLan &&
            typeof navigator !== 'undefined' &&
            navigator.onLine !== false &&
            retryCount < 2
        ) {
            originalRequest._retryCount = retryCount + 1;
            console.warn(`Backend waking up (retry ${originalRequest._retryCount}/2)...`);
            await sleep(1200 * originalRequest._retryCount);
            return apiClient(originalRequest);
        }

        // 3. Genuine unreachable backend -> activate auto-recovery polling & serve cached GET
        // Never mark whole app offline simply because an external Gemini AI request timed out
        if (isNetworkUnreachable && !reqUrl.includes('/api/ai/')) {
            setBackendReachable(false);
            error.isOfflineError = true;

            const method = (originalRequest.method || 'get').toLowerCase();
            if (method === 'get') {
                const cached = readCachedResponse(originalRequest);
                if (cached !== undefined) {
                    return {
                        data: cached,
                        status: 200,
                        statusText: 'OK (Offline Cache)',
                        headers: {},
                        config: originalRequest,
                        _fromOfflineCache: true,
                    };
                }
            }
        }

        // 4. Expired Token Handling (only when online and 401 from backend)
        if (error.response && error.response.status === 401) {
            const urlStr = originalRequest.url || '';
            const isAuthUrl =
                urlStr.includes('/api/auth/login') ||
                urlStr.includes('/api/auth/register') ||
                urlStr.includes('/api/auth/forgot-password') ||
                urlStr.includes('/api/auth/verify-email') ||
                urlStr.includes('/api/auth/quick-verify');

            if (!isAuthUrl) {
                clearUserHttpCaches();
                localStorage.removeItem('access_token');
                localStorage.removeItem('user');
                window.location.href = '/';
            }
        }

        return Promise.reject(error);
    },
);

// ── Auth API ──────────────────────────────────────────────────────────────────
export const authAPI = {
    register: (data) => apiClient.post('/api/auth/register', data),
    login: (data) => apiClient.post('/api/auth/login', data),
    verifyOtp: (data) => apiClient.post('/api/auth/verify-otp', data),
    resendOtp: (data) => apiClient.post('/api/auth/resend-otp', data),
    verifyEmail: (token) => apiClient.get('/api/auth/verify-email', { params: { token } }),
    resendVerification: (email) => apiClient.post('/api/auth/resend-verification', null, { params: { email } }),
    getMe: () => apiClient.get('/api/auth/me'),
    updateMe: (data) => apiClient.put('/api/auth/me', data),
    forgotPassword: (data) => apiClient.post('/api/auth/forgot-password', data),
    resetPassword: (data) => apiClient.post('/api/auth/reset-password', data),
};

// ── Transactions API ──────────────────────────────────────────────────────────
export const transactionsAPI = {
    create: (data) => apiClient.post('/api/transactions/', data),
    batchCreate: (items) => apiClient.post('/api/transactions/batch', items),
    batchCreateEntries: (payload) => apiClient.post('/api/transactions/batch-create', payload),
    batchUndo: (payload) => apiClient.post('/api/transactions/batch-undo', payload),
    classify: (id, data) => apiClient.patch(`/api/transactions/${id}/classify`, data),
    reviewQueue: () => apiClient.get('/api/transactions/review-queue'),
    list: (params) => apiClient.get('/api/transactions/', { params }),
    get: (id) => apiClient.get(`/api/transactions/${id}`),
    update: (id, data) => apiClient.put(`/api/transactions/${id}`, data),
    delete: (id) => apiClient.delete(`/api/transactions/${id}`),
    deleteAll: () => apiClient.delete('/api/transactions/all'),
    monthlySummary: (year, month) => apiClient.get('/api/transactions/summary/monthly', { params: { year, month } }),
    categoryBreakdown: (year, month) => apiClient.get('/api/transactions/summary/category-breakdown', { params: { year, month } }),
    weeklySummary: (week_start) => apiClient.get('/api/transactions/summary/weekly', { params: { week_start } }),
};

// ── Analytics API ─────────────────────────────────────────────────────────────
export const analyticsAPI = {
    getRecommendations: () => apiClient.get('/api/analytics/recommendations'),
    predictRisk: (data) => apiClient.post('/api/analytics/predict-risk', data),
    getDashboard: (params) => apiClient.get('/api/analytics/dashboard-summary', params ? { params } : undefined),
    getDashboardFiltered: (month, year) => apiClient.get('/api/analytics/dashboard-filtered', { params: { month, year } }),
    predictCategory: (note, amount) => apiClient.post('/api/analytics/predict-category', { note, amount }),
    parseSms: (text) => apiClient.post('/api/analytics/parse-sms', { text }),
    getSmsWebhookConfig: () => apiClient.get('/api/analytics/sms-webhook/config'),
    rotateSmsWebhookToken: () => apiClient.post('/api/analytics/sms-webhook/rotate-token'),
    triggerSmsWebhook: (payload) => apiClient.post('/api/analytics/sms-webhook', payload),
    chat: (message) => apiClient.post('/api/analytics/chat', { message }),
    getForecast: () => apiClient.get('/api/analytics/forecast'),
    getAnomalies: () => apiClient.get('/api/analytics/anomalies'),
};

export const categoriesAPI = {
    list: () => apiClient.get('/api/categories'),
    create: (data) => apiClient.post('/api/categories', data),
    delete: (id) => apiClient.delete(`/api/categories/${id}`),
};

export const walletsAPI = {
    list: () => apiClient.get('/api/wallets'),
    create: (data) => apiClient.post('/api/wallets', data),
    update: (id, data) => apiClient.put(`/api/wallets/${id}`, data),
    delete: (id) => apiClient.delete(`/api/wallets/${id}`),
    transfer: (data) => apiClient.post('/api/wallets/transfer', data),
    getTransfers: () => apiClient.get('/api/wallets/transfers'),
};

export const loansAPI = {
    list: () => apiClient.get('/api/loans'),
    create: (data) => apiClient.post('/api/loans', data),
    update: (id, data) => apiClient.put(`/api/loans/${id}`, data),
    settle: (id) => apiClient.patch(`/api/loans/${id}/settle`),
    delete: (id) => apiClient.delete(`/api/loans/${id}`),
};

export const goalsAPI = {
    list: () => apiClient.get('/api/goals/'),
    create: (data) => apiClient.post('/api/goals/', data),
    update: (id, data) => apiClient.put(`/api/goals/${id}`, data),
    deposit: (id, data) => apiClient.patch(`/api/goals/${id}/deposit`, data),
    delete: (id) => apiClient.delete(`/api/goals/${id}`),
};

export const budgetsAPI = {
    status: (month, year) => apiClient.get('/api/budgets/status', { params: { month, year } }),
    list: () => apiClient.get('/api/budgets/'),
    set: (data) => apiClient.post('/api/budgets/', data),
    rollover: (month, year) => apiClient.post('/api/budgets/rollover', null, { params: { month, year } }),
    delete: (id) => apiClient.delete(`/api/budgets/${id}`),
    deleteByCategory: (category, month, year) => apiClient.delete('/api/budgets/by-category', { params: { category, month, year } }),
    getAdaptivePlan: (month, year) => apiClient.get('/api/budgets/adaptive-plan', { params: { month, year } }),
    applyAdaptivePlan: (payload) => apiClient.post('/api/budgets/adaptive-plan/apply', payload),
    dismissAdaptivePlan: (payload) => apiClient.post('/api/budgets/adaptive-plan/dismiss', payload),
    getExpectedEvents: () => apiClient.get('/api/budgets/expected-events'),
    createExpectedEvent: (payload) => apiClient.post('/api/budgets/expected-events', payload),
    deleteExpectedEvent: (id) => apiClient.delete(`/api/budgets/expected-events/${id}`),
};

export const billsAPI = {
    list: () => apiClient.get('/api/bills/'),
    create: (data) => apiClient.post('/api/bills/', data),
    update: (id, data) => apiClient.put(`/api/bills/${id}`, data),
    togglePaid: (id) => apiClient.patch(`/api/bills/${id}/toggle-paid`),
    pay: (id) => apiClient.post(`/api/bills/${id}/pay`),
    delete: (id) => apiClient.delete(`/api/bills/${id}`),
};

export const syncAPI = {
    getVault: () => apiClient.get('/api/sync/vault'),
    restoreVault: (payload) => apiClient.post('/api/sync/vault/restore', payload),
};

export const insightsAPI = {
    getInsights: (params = {}) => apiClient.get('/api/insights', { params }),
    explain: (payload) => apiClient.post('/api/insights/explain', payload, { timeout: 15000 }),
};

// ── Global Announcement Banner API ───────────────────────────────────────────
export const announcementAPI = {
    getActive: () => apiClient.get('/api/announcement/active'),
};

// ── Hidden Admin Panel & 2-Tier RBAC API (403 enforced server-side) ──────────
export const adminAPI = {
    overview: () => apiClient.get('/api/admin/overview'),
    stats: () => apiClient.get('/api/admin/stats'),
    users: () => apiClient.get('/api/admin/users'),
    listInvites: () => apiClient.get('/api/admin/invites'),
    createInvite: (email) => apiClient.post('/api/admin/invites', { email }),
    acceptInvite: (token) => apiClient.post('/api/admin/invites/accept', { token }),
    promoteAdmin: (userId) => apiClient.post(`/api/admin/users/${userId}/promote`),
    revokeAdmin: (userId) => apiClient.post(`/api/admin/users/${userId}/revoke`),
    setSuspended: (userId, suspended) => apiClient.patch(`/api/admin/users/${userId}/suspend`, { suspended }),
    deleteUser: (userId) => apiClient.delete(`/api/admin/users/${userId}`),
    postAnnouncement: (payload) => apiClient.post('/api/admin/announcement', payload),
    clearAnnouncement: () => apiClient.delete('/api/admin/announcement'),
    createFlag: (payload) => apiClient.post('/api/admin/flags', payload),
    listFlags: (status) => apiClient.get('/api/admin/flags', { params: status ? { status } : {} }),
    resolveFlag: (flagId, action) => apiClient.patch(`/api/admin/flags/${flagId}`, { action }),
    auditLogs: (limit = 100) => apiClient.get('/api/admin/audit-logs', { params: { limit } }),
};

// ── 3-Layer Hybrid Agentic AI Copilot API ─────────────────────────────────────
export const aiAPI = {
    chat: (message, history = [], extra = {}) =>
        apiClient.post('/api/ai/chat', { message, history, ...extra }, { timeout: 45000 }),
    chatStream: async (message, history = [], { onStatus, signal } = {}) => {
        const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
        const baseUrl = apiClient.defaults.baseURL || '';
        const res = await fetch(`${baseUrl}/api/ai/chat`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'text/event-stream',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({
                message,
                history,
                stream: true,
                timezone: 'Asia/Dhaka',
            }),
            signal,
        });
        if (!res.ok) {
            let detail = `Request failed (${res.status})`;
            try {
                const errJson = await res.json();
                if (errJson?.detail) detail = typeof errJson.detail === 'string' ? errJson.detail : detail;
            } catch {}
            const err = new Error(detail);
            err.response = { status: res.status, data: { detail } };
            throw err;
        }
        const ctype = (res.headers.get('content-type') || '').toLowerCase();
        if (!ctype.includes('text/event-stream') || !res.body) {
            return { data: await res.json() };
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        let finalResult = null;
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const chunks = buffer.split('\n\n');
            buffer = chunks.pop() || '';
            for (const rawEvent of chunks) {
                const lines = rawEvent.split('\n');
                let eventName = 'message';
                let dataStr = '';
                for (const line of lines) {
                    if (line.startsWith('event:')) eventName = line.slice(6).trim();
                    else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
                }
                if (!dataStr) continue;
                try {
                    const parsed = JSON.parse(dataStr);
                    if (eventName === 'status' && parsed?.step && onStatus) onStatus(parsed.step);
                    else if (eventName === 'result') finalResult = parsed;
                    else if (eventName === 'error') {
                        const err = new Error(parsed?.detail || 'AI error');
                        err.response = { status: parsed?.status_code || 503, data: { detail: parsed?.detail } };
                        throw err;
                    }
                } catch (parseErr) {
                    if (parseErr?.response) throw parseErr;
                }
            }
        }
        if (!finalResult) {
            throw new Error('AI stream ended before completing.');
        }
        return { data: finalResult };
    },
    confirmAction: (payload) =>
        apiClient.post('/api/ai/actions/confirm', payload, { timeout: 20000 }),
    undoAction: (undoToken) =>
        apiClient.post('/api/ai/actions/undo', { undo_token: undoToken }, { timeout: 15000 }),
    parseTransaction: (text) =>
        apiClient.post('/api/ai/parse-transaction', { text }, { timeout: 25000 }),
    parseEntries: (payload) =>
        apiClient.post('/api/ai/parse-entries', payload, { timeout: 25000 }),
    parseVoice: (formData) =>
        apiClient.post('/api/ai/parse-voice', formData, {
            headers: { 'Content-Type': 'multipart/form-data' },
            timeout: 30000,
        }),
    transcribe: (formData) =>
        apiClient.post('/api/ai/transcribe', formData, {
            headers: { 'Content-Type': 'multipart/form-data' },
            timeout: 30000,
        }),
};

export default apiClient;
