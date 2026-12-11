import React, { useState, useEffect } from 'react';
import AppIcon from './AppIcon';
import { isEffectivelyOffline, getQueue, setManualOffline } from '../services/offlineSyncService';
import { checkBackendHealth } from '../api/client';

/**
 * OfflineBar — shows a persistent banner when the device loses connectivity
 * or when Offline Mode is active. Removes itself automatically when reconnected.
 */
const OfflineBar = () => {
  const [isOnline, setIsOnline] = useState(() => !isEffectivelyOffline());
  const [wasOffline, setWasOffline] = useState(false);
  const [showReconnected, setShowReconnected] = useState(false);
  const [pendingCount, setPendingCount] = useState(() => getQueue().length);
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    let timer = null;
    const syncConnectivity = () => {
      const onlineNow = !isEffectivelyOffline();
      setIsOnline(onlineNow);
      setPendingCount(getQueue().length);
      if (!onlineNow) {
        setWasOffline(true);
        setShowReconnected(false);
      } else if (wasOffline) {
        setShowReconnected(true);
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          setShowReconnected(false);
          setWasOffline(false);
        }, 3000);
      }
    };

    window.addEventListener('online', syncConnectivity);
    window.addEventListener('offline', syncConnectivity);
    window.addEventListener('mm-connectivity-change', syncConnectivity);
    window.addEventListener('mm-sync-queue-change', syncConnectivity);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('online', syncConnectivity);
      window.removeEventListener('offline', syncConnectivity);
      window.removeEventListener('mm-connectivity-change', syncConnectivity);
      window.removeEventListener('mm-sync-queue-change', syncConnectivity);
    };
  }, [wasOffline]);

  const handleRetry = async () => {
    setRetrying(true);
    try {
      setManualOffline(false);
      await checkBackendHealth();
    } finally {
      setRetrying(false);
    }
  };

  if (isOnline && !showReconnected) return null;

  return (
    <div
      className={`offline-bar flex items-center justify-center gap-2 transition-colors ${
        isOnline ? 'bg-green-500' : 'bg-amber-600'
      }`}
      role="status"
      aria-live="polite"
    >
      {isOnline ? (
        <>
          <AppIcon name="wifi" size={14} />
          Back online — syncing pending changes with cloud.
        </>
      ) : (
        <>
          <AppIcon name="wifi-off" size={14} />
          <span>
            Offline Mode active — viewing cached data{pendingCount > 0 ? ` (${pendingCount} pending sync)` : ''}.
          </span>
          <button
            type="button"
            onClick={handleRetry}
            disabled={retrying}
            className="ml-2 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/20 hover:bg-white/30 text-white text-[11px] font-bold transition-colors disabled:opacity-60"
          >
            <AppIcon name="refresh-cw" size={12} className={retrying ? 'animate-spin' : ''} />
            {retrying ? 'Checking...' : 'Reconnect'}
          </button>
        </>
      )}
    </div>
  );
};

export default OfflineBar;
