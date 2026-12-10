/**
 * vaultService.js
 * User-scoped full-account snapshot + IndexedDB mirror + automatic cloud container recovery.
 * Protects Bills, Loans, Wallets, WalletTransfers, Goals, CategoryBudgets, CustomCategories,
 * User Profile settings, SMS Webhook Token, and Transactions across container restarts / updates.
 */
import { syncAPI, writeCachedResponse, getCurrentUserEmail } from '../api/client';
import { getQueue } from './offlineSyncService';

const VAULT_PREFIX = 'mm_vault_v2:';
const IDB_NAME = 'MoneyManagerVaultDB';
const IDB_STORE = 'vaults';

let _reconcilePromise = null;
let _snapshotTimer = null;

function _keyFor(email) {
    return `${VAULT_PREFIX}${String(email || getCurrentUserEmail()).trim().toLowerCase()}`;
}

function _openIdb() {
    return new Promise((resolve) => {
        if (typeof indexedDB === 'undefined') {
            resolve(null);
            return;
        }
        try {
            const req = indexedDB.open(IDB_NAME, 1);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(IDB_STORE)) {
                    db.createObjectStore(IDB_STORE, { keyPath: 'email' });
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
}

async function _readFromIdb(email) {
    const normEmail = String(email || getCurrentUserEmail()).trim().toLowerCase();
    const db = await _openIdb();
    if (!db) return null;
    return new Promise((resolve) => {
        try {
            const tx = db.transaction(IDB_STORE, 'readonly');
            const req = tx.objectStore(IDB_STORE).get(normEmail);
            req.onsuccess = () => resolve(req.result || null);
            req.onerror = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
}

async function _writeToIdb(vault) {
    if (!vault || !vault.email) return;
    const db = await _openIdb();
    if (!db) return;
    return new Promise((resolve) => {
        try {
            const tx = db.transaction(IDB_STORE, 'readwrite');
            tx.objectStore(IDB_STORE).put({ ...vault, email: String(vault.email).trim().toLowerCase() });
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
        } catch {
            resolve(false);
        }
    });
}

export function readVaultSync(email) {
    try {
        const raw = localStorage.getItem(_keyFor(email));
        if (raw) {
            return JSON.parse(raw);
        }
    } catch {
        // ignore parse error
    }
    return null;
}

export function writeVaultSync(vault) {
    if (!vault || !vault.email) return;
    const norm = {
        version: 2,
        ...vault,
        email: String(vault.email).trim().toLowerCase(),
        updatedAt: Date.now(),
    };
    try {
        localStorage.setItem(_keyFor(norm.email), JSON.stringify(norm));
    } catch {
        // if localStorage is full, trim cached transactions slightly in localStorage while preserving full IDB copy
        try {
            const trimmed = { ...norm, transactions: (norm.transactions || []).slice(0, 600) };
            localStorage.setItem(_keyFor(norm.email), JSON.stringify(trimmed));
        } catch {
            // ignore
        }
    }
    _writeToIdb(norm);
}

function _primeHttpCachesFromVault(vault) {
    if (!vault) return;
    try {
        if (Array.isArray(vault.bills)) {
            writeCachedResponse({ url: '/api/bills/' }, vault.bills);
        }
        if (Array.isArray(vault.loans)) {
            const lent = vault.loans.filter(l => l.type === 'lent' && !l.is_settled).reduce((s, l) => s + Number(l.amount || 0), 0);
            const borrowed = vault.loans.filter(l => l.type === 'borrowed' && !l.is_settled).reduce((s, l) => s + Number(l.amount || 0), 0);
            writeCachedResponse({ url: '/api/loans' }, {
                loans: vault.loans,
                summary: { total_lent: lent, total_borrowed: borrowed, net: lent - borrowed },
            });
        }
        if (Array.isArray(vault.wallets)) {
            const total = vault.wallets.reduce((s, w) => s + Number(w.balance || 0), 0);
            writeCachedResponse({ url: '/api/wallets' }, { wallets: vault.wallets, total_balance: total });
        }
        if (Array.isArray(vault.wallet_transfers)) {
            writeCachedResponse({ url: '/api/wallets/transfers' }, {
                transfers: vault.wallet_transfers.map(tr => ({
                    id: tr.id,
                    from_wallet: tr.from_wallet_name || tr.from_wallet || '?',
                    to_wallet: tr.to_wallet_name || tr.to_wallet || '?',
                    amount: tr.amount,
                    date: tr.date,
                    note: tr.note,
                })),
            });
        }
        if (Array.isArray(vault.goals)) {
            writeCachedResponse({ url: '/api/goals/' }, vault.goals);
        }
        if (Array.isArray(vault.category_budgets)) {
            writeCachedResponse({ url: '/api/budgets/' }, vault.category_budgets);
        }
        if (Array.isArray(vault.custom_categories)) {
            const defaults = [
                { name: 'Food/Dining', icon: '🍔', color: '#f59e0b', type: 'expense', is_custom: false },
                { name: 'Housing/Rent', icon: '🏠', color: '#06b6d4', type: 'expense', is_custom: false },
                { name: 'Transport', icon: '🚗', color: '#10b981', type: 'expense', is_custom: false },
                { name: 'Entertainment', icon: '🎮', color: '#8b5cf6', type: 'expense', is_custom: false },
                { name: 'Utilities', icon: '⚡', color: '#3b82f6', type: 'expense', is_custom: false },
                { name: 'Healthcare', icon: '💊', color: '#f43f5e', type: 'expense', is_custom: false },
                { name: 'Shopping', icon: '🛍', color: '#f97316', type: 'expense', is_custom: false },
                { name: 'Other', icon: '📦', color: '#84cc16', type: 'both', is_custom: false },
            ];
            const customItems = vault.custom_categories.map(c => ({ ...c, is_custom: true }));
            writeCachedResponse({ url: '/api/categories' }, {
                categories: [...defaults, ...customItems],
                custom_categories: customItems,
            });
        }
    } catch {
        // ignore cache write issues
    }
}

const SEED_TX_COUNTS = new Set([0, 15, 68]);

export function _isNonSeedTransactionList(txList) {
    if (!Array.isArray(txList) || txList.length === 0) return false;
    if (!SEED_TX_COUNTS.has(txList.length)) return true;
    // Any transaction dated outside September 2026 (e.g., December 2026) proves real user data
    return txList.some((t) => t && t.date && !String(t.date).startsWith('2026-09'));
}

function _isSeedOnlyServerTxs(txList) {
    if (!Array.isArray(txList) || txList.length === 0) return true;
    return SEED_TX_COUNTS.has(txList.length) && !_isNonSeedTransactionList(txList);
}

function _collectCachedTransactionsFromHttpCache(email) {
    try {
        const normEmail = String(email || getCurrentUserEmail()).trim().toLowerCase();
        const prefixes = [
            `mm_http_cache:${normEmail}:/api/transactions/`,
            'mm_http_cache:/api/transactions/',
        ];
        let best = null;
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (!k || !prefixes.some((p) => k.startsWith(p))) continue;
            const parsed = JSON.parse(localStorage.getItem(k) || 'null');
            if (Array.isArray(parsed) && _isNonSeedTransactionList(parsed)) {
                if (!best || parsed.length > best.length) {
                    best = parsed;
                }
            }
        }
        return best;
    } catch {
        return null;
    }
}

function _buildVaultFromServer(serverData, existingVault = null) {
    const email = (serverData?.user_profile?.email || existingVault?.email || getCurrentUserEmail()).toLowerCase();
    const serverTxs = serverData.transactions || [];
    const existingTxs = existingVault?.transactions || [];
    const serverLooksReset = _serverLooksFreshlyReset(serverData) || _isSeedOnlyServerTxs(serverTxs);
    const localHasRealTxs =
        !existingVault?.user_reset_intentional &&
        (Boolean(existingVault?.transactions_authoritative) || _isNonSeedTransactionList(existingTxs));
    const chosenTxs = (serverLooksReset && localHasRealTxs && _isNonSeedTransactionList(existingTxs))
        ? existingTxs
        : serverTxs;
    const isAuthoritative = Boolean(
        existingVault?.transactions_authoritative ||
        _isNonSeedTransactionList(chosenTxs)
    );
    return {
        version: 2,
        email,
        db_instance_id: serverData.db_instance_id || existingVault?.db_instance_id || null,
        database: serverData.database || existingVault?.database || 'sqlite',
        persistence_mode: serverData.persistence_mode || existingVault?.persistence_mode || 'local-sqlite',
        user_profile: serverData.user_profile || existingVault?.user_profile || {},
        custom_categories: serverData.custom_categories || [],
        wallets: serverData.wallets || [],
        wallet_transfers: serverData.wallet_transfers || [],
        loans: serverData.loans || [],
        bills: serverData.bills || [],
        goals: serverData.goals || [],
        category_budgets: serverData.category_budgets || [],
        transactions: chosenTxs,
        transactions_authoritative: isAuthoritative,
        user_reset_intentional: false,
    };
}

function _hasRestorableLocalData(localVault) {
    if (!localVault) return false;
    return (
        (localVault.bills && localVault.bills.length > 0) ||
        (localVault.loans && localVault.loans.length > 0) ||
        (localVault.wallets && localVault.wallets.length > 0) ||
        (localVault.wallet_transfers && localVault.wallet_transfers.length > 0) ||
        (localVault.goals && localVault.goals.length > 0) ||
        (localVault.custom_categories && localVault.custom_categories.length > 0) ||
        (localVault.category_budgets && localVault.category_budgets.length > 0) ||
        Boolean(localVault.transactions_authoritative) ||
        _isNonSeedTransactionList(localVault.transactions)
    );
}

function _serverLooksFreshlyReset(serverData) {
    const counts = serverData?.entity_counts || {};
    const featuresEmpty =
        (counts.bills || 0) === 0 &&
        (counts.loans || 0) === 0 &&
        (counts.wallets || 0) === 0 &&
        (counts.goals || 0) === 0 &&
        (counts.category_budgets || 0) === 0 &&
        (counts.custom_categories || 0) === 0;
    const serverTxs = serverData?.transactions || [];
    const isSeedTx = _isSeedOnlyServerTxs(serverTxs);
    return featuresEmpty && isSeedTx;
}

export async function reconcileWithServerVault(user) {
    if (!user || !user.email) return null;
    if (_reconcilePromise) return _reconcilePromise;

    _reconcilePromise = (async () => {
        const email = String(user.email).trim().toLowerCase();
        const lsVault = readVaultSync(email);
        const idbVault = await _readFromIdb(email);
        let localVault = lsVault || idbVault;
        if (lsVault && idbVault && !_isNonSeedTransactionList(lsVault.transactions) && _isNonSeedTransactionList(idbVault.transactions)) {
            localVault = {
                ...lsVault,
                transactions: idbVault.transactions,
                transactions_authoritative: true,
            };
        }

        // Migrate legacy v1 authoritative ledger & legacy unscoped caches into localVault once if present
        try {
            const legacy = JSON.parse(localStorage.getItem('mm_authoritative_ledger_v1') || 'null');
            const alreadyMigratedV1 = localStorage.getItem('mm_migrated_v1_caches') === '1';
            const readLegacyCache = (url) => {
                try {
                    const r = localStorage.getItem(`mm_http_cache:${url}:`);
                    return r ? JSON.parse(r) : null;
                } catch { return null; }
            };
            const legacyBills = !alreadyMigratedV1 ? readLegacyCache('/api/bills/') : null;
            const legacyLoans = !alreadyMigratedV1 ? readLegacyCache('/api/loans')?.loans : null;
            const legacyWallets = !alreadyMigratedV1 ? readLegacyCache('/api/wallets')?.wallets : null;
            const legacyTransfers = !alreadyMigratedV1 ? readLegacyCache('/api/wallets/transfers')?.transfers : null;
            const legacyGoals = !alreadyMigratedV1 ? readLegacyCache('/api/goals/') : null;
            const legacyBudgets = !alreadyMigratedV1 ? readLegacyCache('/api/budgets/') : null;
            const legacyCats = !alreadyMigratedV1 ? readLegacyCache('/api/categories')?.custom_categories : null;

            const hasAnyLegacy =
                (legacy && legacy.active && Array.isArray(legacy.items)) ||
                (Array.isArray(legacyBills) && legacyBills.length > 0) ||
                (Array.isArray(legacyLoans) && legacyLoans.length > 0) ||
                (Array.isArray(legacyWallets) && legacyWallets.length > 0) ||
                (Array.isArray(legacyGoals) && legacyGoals.length > 0) ||
                (Array.isArray(legacyBudgets) && legacyBudgets.length > 0) ||
                (Array.isArray(legacyCats) && legacyCats.length > 0);

            if (hasAnyLegacy) {
                const legacyRealTxs = (legacy && Array.isArray(legacy.items) && _isNonSeedTransactionList(legacy.items)) ? legacy.items : null;
                const mergedTxs = _isNonSeedTransactionList(localVault?.transactions)
                    ? localVault.transactions
                    : (legacyRealTxs || (localVault?.transactions?.length ? localVault.transactions : (legacy?.items || [])));
                localVault = {
                    version: 2,
                    email,
                    db_instance_id: localVault?.db_instance_id || null,
                    user_profile: localVault?.user_profile || {
                        email,
                        full_name: user.full_name,
                        monthly_income: user.monthly_income,
                        target_savings_goal: user.target_savings_goal,
                        currency: user.currency,
                    },
                    custom_categories: localVault?.custom_categories?.length ? localVault.custom_categories : (legacyCats || []),
                    wallets: localVault?.wallets?.length ? localVault.wallets : (legacyWallets || []),
                    wallet_transfers: localVault?.wallet_transfers?.length ? localVault.wallet_transfers : (legacyTransfers || []),
                    loans: localVault?.loans?.length ? localVault.loans : (legacyLoans || []),
                    bills: localVault?.bills?.length ? localVault.bills : (legacyBills || []),
                    goals: localVault?.goals?.length ? localVault.goals : (legacyGoals || []),
                    category_budgets: localVault?.category_budgets?.length ? localVault.category_budgets : (legacyBudgets || []),
                    transactions: mergedTxs,
                    transactions_authoritative: Boolean(localVault?.transactions_authoritative || (legacy && legacy.active) || _isNonSeedTransactionList(mergedTxs)),
                    user_reset_intentional: false,
                };
                localStorage.setItem('mm_migrated_v1_caches', '1');
            }
        } catch {
            // ignore legacy parse issues
        }

        try {
            // Rescue non-seed transactions (e.g. December) from HTTP cache if localVault lacks them
            const cachedTxs = _collectCachedTransactionsFromHttpCache(email);
            if (cachedTxs && (!localVault || !_isNonSeedTransactionList(localVault.transactions))) {
                localVault = {
                    version: 2,
                    email,
                    user_profile: localVault?.user_profile || {
                        email,
                        full_name: user.full_name,
                        monthly_income: user.monthly_income,
                        target_savings_goal: user.target_savings_goal,
                        currency: user.currency,
                    },
                    custom_categories: localVault?.custom_categories || [],
                    wallets: localVault?.wallets || [],
                    wallet_transfers: localVault?.wallet_transfers || [],
                    loans: localVault?.loans || [],
                    bills: localVault?.bills || [],
                    goals: localVault?.goals || [],
                    category_budgets: localVault?.category_budgets || [],
                    db_instance_id: localVault?.db_instance_id || null,
                    transactions: cachedTxs,
                    transactions_authoritative: true,
                    user_reset_intentional: false,
                };
            }

            const res = await syncAPI.getVault();
            if (!res || !res.data || res._fromOfflineCache) {
                return { status: 'offline', vault: localVault };
            }
            const serverData = res.data;

            const instanceChanged =
                Boolean(localVault?.db_instance_id) &&
                Boolean(serverData?.db_instance_id) &&
                localVault.db_instance_id !== serverData.db_instance_id;

            const legacyNeedsRestore =
                !localVault?.db_instance_id &&
                _hasRestorableLocalData(localVault) &&
                _serverLooksFreshlyReset(serverData);

            const localHasRealTxs =
                Boolean(localVault) &&
                !localVault.user_reset_intentional &&
                (Boolean(localVault.transactions_authoritative) || _isNonSeedTransactionList(localVault.transactions)) &&
                _isNonSeedTransactionList(localVault.transactions);
            const serverOnlyHasSeedTxs = _isSeedOnlyServerTxs(serverData?.transactions || []);
            const needsFullRestore = (instanceChanged || legacyNeedsRestore) && _hasRestorableLocalData(localVault) && _serverLooksFreshlyReset(serverData);
            const needsTxOnlyRecovery = localHasRealTxs && serverOnlyHasSeedTxs;

            // Detect container wipe OR partial wipe (features restored earlier while December transactions stayed seed-only)
            if (localVault && !localVault.user_reset_intentional && (needsFullRestore || needsTxOnlyRecovery)) {
                const shouldRestoreTxs = Boolean(localVault.transactions_authoritative || _isNonSeedTransactionList(localVault.transactions));
                const restorePayload = {
                    mode: 'merge_missing',
                    restore_transactions: shouldRestoreTxs,
                    user_profile: localVault.user_profile || null,
                    custom_categories: localVault.custom_categories || [],
                    wallets: localVault.wallets || [],
                    wallet_transfers: localVault.wallet_transfers || [],
                    loans: localVault.loans || [],
                    bills: localVault.bills || [],
                    goals: localVault.goals || [],
                    category_budgets: localVault.category_budgets || [],
                    transactions: shouldRestoreTxs ? (localVault.transactions || []) : [],
                };

                const restoreRes = await syncAPI.restoreVault(restorePayload);
                const freshRes = await syncAPI.getVault();
                const updatedVault = _buildVaultFromServer(freshRes.data, localVault);
                writeVaultSync(updatedVault);
                _primeHttpCachesFromVault(updatedVault);

                if (typeof window !== 'undefined') {
                    window.dispatchEvent(new CustomEvent('mm-data-synced', {
                        detail: { restored: true, counts: restoreRes.data?.restored },
                    }));
                }
                return { status: 'restored', vault: updatedVault, restoredCounts: restoreRes.data?.restored };
            }

            // Same DB instance (or new browser session on an already-populated server):
            // Keep server authoritative unless offline queue still has unsynced writes
            const freshVault = _buildVaultFromServer(serverData, localVault);
            if (getQueue().length === 0) {
                writeVaultSync(freshVault);
                _primeHttpCachesFromVault(freshVault);
            }
            return { status: 'synced', vault: freshVault };
        } catch {
            return { status: 'offline', vault: localVault };
        } finally {
            _reconcilePromise = null;
        }
    })();

    return _reconcilePromise;
}

export function scheduleVaultSnapshot(options = {}) {
    if (typeof window === 'undefined') return;
    if (_snapshotTimer) clearTimeout(_snapshotTimer);
    _snapshotTimer = setTimeout(async () => {
        try {
            if (_reconcilePromise) {
                await _reconcilePromise;
            }
            const res = await syncAPI.getVault();
            if (!res || !res.data || res._fromOfflineCache) return;
            const prev = readVaultSync(res.data?.user_profile?.email);
            const next = _buildVaultFromServer(res.data, prev);
            if (options.markTransactionsAuthoritative !== undefined) {
                next.transactions_authoritative = Boolean(options.markTransactionsAuthoritative);
            }
            next.user_reset_intentional = false;
            writeVaultSync(next);
            _primeHttpCachesFromVault(next);
        } catch {
            // ignore transient snapshot errors
        }
    }, 250);
}

export function patchLocalVault(updater) {
    const email = getCurrentUserEmail();
    if (!email || email === 'guest') return null;
    const current = readVaultSync(email) || {
        version: 2,
        email,
        custom_categories: [],
        wallets: [],
        wallet_transfers: [],
        loans: [],
        bills: [],
        goals: [],
        category_budgets: [],
        transactions: [],
        transactions_authoritative: false,
    };
    const next = updater({ ...current });
    if (next) {
        next.user_reset_intentional = false;
        writeVaultSync(next);
        _primeHttpCachesFromVault(next);
    }
    return next;
}

export function markVaultReset(dbInstanceId = null) {
    const email = getCurrentUserEmail();
    if (!email || email === 'guest') return;
    const emptyVault = {
        version: 2,
        email,
        db_instance_id: dbInstanceId || readVaultSync(email)?.db_instance_id || null,
        user_profile: { email },
        custom_categories: [],
        wallets: [],
        wallet_transfers: [],
        loans: [],
        bills: [],
        goals: [],
        category_budgets: [],
        transactions: [],
        transactions_authoritative: true,
        user_reset_intentional: true,
    };
    writeVaultSync(emptyVault);
    try {
        localStorage.removeItem('mm_authoritative_ledger_v1');
    } catch {
        // ignore
    }
}
