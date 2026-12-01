/**
 * offlineSyncService.js
 * Lightweight localStorage-backed queue & connectivity manager for offline sync.
 * Stores pending CREATE / UPDATE / DELETE actions and replays them
 * in order when the network/server reconnects.
 */

const QUEUE_KEY = 'mm_pending_sync_queue';
const MANUAL_OFFLINE_KEY = 'mm_manual_offline_mode';

function _activeUserEmail() {
    try {
        const u = JSON.parse(localStorage.getItem('user') || 'null');
        return u && u.email ? String(u.email).trim().toLowerCase() : null;
    } catch {
        return null;
    }
}

let _backendReachable = true;
let _healthCheckFn = null;
let _recoveryTimer = null;

function _notifyQueueChange() {
    if (typeof window !== 'undefined') {
        window.dispatchEvent(
            new CustomEvent('mm-sync-queue-change', {
                detail: { count: getQueue().length, queue: getQueue() },
            }),
        );
    }
}

function _notifyConnectivityChange() {
    if (typeof window !== 'undefined') {
        window.dispatchEvent(
            new CustomEvent('mm-connectivity-change', {
                detail: {
                    isOnline: !isEffectivelyOffline(),
                    manualOffline: isManualOffline(),
                    backendReachable: _backendReachable,
                },
            }),
        );
    }
}

function _stopRecoveryPolling() {
    if (_recoveryTimer !== null) {
        clearInterval(_recoveryTimer);
        _recoveryTimer = null;
    }
}

function _startRecoveryPolling() {
    if (typeof window === 'undefined' || _recoveryTimer !== null || !_healthCheckFn) {
        return;
    }
    _recoveryTimer = setInterval(async () => {
        if (_backendReachable || isHardOffline()) {
            _stopRecoveryPolling();
            return;
        }
        try {
            const ok = await _healthCheckFn();
            if (ok) {
                setBackendReachable(true);
            }
        } catch {
            // remain in retry polling until server is back
        }
    }, 8000);
}

/** Register backend health probe used for automatic recovery after transient disconnects */
export function registerHealthCheck(fn) {
    _healthCheckFn = fn;
    if (!_backendReachable && !isHardOffline()) {
        _startRecoveryPolling();
    }
}

/** @returns {boolean} True if user explicitly toggled manual offline mode in Settings */
export function isManualOffline() {
    try {
        return localStorage.getItem(MANUAL_OFFLINE_KEY) === 'true';
    } catch {
        return false;
    }
}

/** @param {boolean} val */
export function setManualOffline(val) {
    try {
        if (val) {
            localStorage.setItem(MANUAL_OFFLINE_KEY, 'true');
            _stopRecoveryPolling();
        } else {
            localStorage.removeItem(MANUAL_OFFLINE_KEY);
            _backendReachable = true;
            _stopRecoveryPolling();
        }
    } catch {
        // ignore storage errors
    }
    _notifyConnectivityChange();
}

/** @param {boolean} reachable */
export function setBackendReachable(reachable) {
    if (reachable) {
        _stopRecoveryPolling();
    }
    if (_backendReachable !== reachable) {
        _backendReachable = reachable;
        _notifyConnectivityChange();
    }
    if (!reachable && !isHardOffline()) {
        _startRecoveryPolling();
    }
}

/** @returns {boolean} True only when device has no network OR user explicitly chose Work Offline Mode */
export function isHardOffline() {
    const browserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    return browserOffline || isManualOffline();
}

/** @returns {boolean} True when browser is offline, backend is unreachable, or manual offline mode is active */
export function isEffectivelyOffline() {
    return isHardOffline() || !_backendReachable;
}

function _readAllQueue() {
    try {
        const parsed = JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]');
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

/** @returns {Array} The current pending queue for the logged-in user */
export function getQueue() {
    const email = _activeUserEmail();
    const all = _readAllQueue();
    if (!email) return all;
    return all.filter(e => !e.userEmail || e.userEmail === email);
}

function _saveQueue(queue) {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
    _notifyQueueChange();
}

/**
 * Add an action to the tail of the queue.
 * @param {{ entity?: string, op: string, payload: object, localId?: string }} action
 * @returns {object} The queued entry (includes generated localId + timestamp)
 */
export function enqueue(action) {
    const entry = {
        localId: `local_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        enqueuedAt: Date.now(),
        entity: action.entity || 'transaction',
        userEmail: _activeUserEmail(),
        ...action,
    };
    _saveQueue([..._readAllQueue(), entry]);
    return entry;
}

/**
 * Remove a single entry by its localId (called after successful server sync).
 * @param {string} localId
 */
export function removeFromQueue(localId) {
    _saveQueue(_readAllQueue().filter(e => e.localId !== localId));
}

/** Wipe pending queue entries for active user (e.g. after full reset). */
export function clearQueue() {
    const email = _activeUserEmail();
    if (!email) {
        localStorage.removeItem(QUEUE_KEY);
    } else {
        const remaining = _readAllQueue().filter(e => e.userEmail && e.userEmail !== email);
        if (remaining.length === 0) {
            localStorage.removeItem(QUEUE_KEY);
        } else {
            localStorage.setItem(QUEUE_KEY, JSON.stringify(remaining));
        }
    }
    _notifyQueueChange();
}

/** @returns {boolean} True if there are unsynced operations waiting */
export function hasPending() {
    return getQueue().length > 0;
}

/** @returns {number} Number of pending operations */
export function pendingCount() {
    return getQueue().length;
}
