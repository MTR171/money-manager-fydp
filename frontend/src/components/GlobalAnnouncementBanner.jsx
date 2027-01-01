import React, { useEffect, useState, useCallback } from 'react';
import { Info, AlertTriangle, X } from 'lucide-react';
import { announcementAPI } from '../api/client';

function dismissedKey(id) {
  return `mm_dismissed_announcement_${id}`;
}

export default function GlobalAnnouncementBanner() {
  const [announcement, setAnnouncement] = useState(null);

  const load = useCallback(async () => {
    try {
      const res = await announcementAPI.getActive();
      const data = res?.data;
      if (data?.active && data?.announcement?.id && data.announcement.message) {
        const key = dismissedKey(data.announcement.id);
        let dismissed = false;
        try {
          dismissed = sessionStorage.getItem(key) === '1';
        } catch {}
        setAnnouncement(dismissed ? null : data.announcement);
      } else {
        setAnnouncement(null);
      }
    } catch {
      // Non-blocking: never interrupt app shell if banner fetch fails
    }
  }, []);

  useEffect(() => {
    load();
    const handler = () => load();
    window.addEventListener('mm-announcement-updated', handler);
    return () => window.removeEventListener('mm-announcement-updated', handler);
  }, [load]);

  if (!announcement) return null;

  const isWarning = announcement.level === 'warning';
  const Icon = isWarning ? AlertTriangle : Info;

  const handleDismiss = () => {
    try {
      sessionStorage.setItem(dismissedKey(announcement.id), '1');
    } catch {}
    setAnnouncement(null);
  };

  return (
    <div
      role="status"
      className={`mx-3 sm:mx-5 md:mx-6 mt-2.5 mb-1 px-3.5 py-2.5 rounded-xl border flex items-start sm:items-center gap-2.5 text-xs sm:text-sm ${
        isWarning
          ? 'bg-[#F97316]/12 border-[#F97316]/35 text-[#F97316]'
          : 'bg-[#14B8A6]/12 border-[#14B8A6]/35 text-[#14B8A6]'
      }`}
    >
      <Icon size={16} strokeWidth={1.75} className="shrink-0 mt-0.5 sm:mt-0" />
      <p className="flex-1 min-w-0 leading-snug text-[#DCE7E2] break-words">
        {announcement.message}
      </p>
      <button
        type="button"
        onClick={handleDismiss}
        aria-label="Dismiss announcement"
        className="shrink-0 p-1 rounded-lg hover:bg-white/10 text-[#8EA39A] hover:text-[#DCE7E2] transition-colors"
      >
        <X size={14} strokeWidth={1.75} />
      </button>
    </div>
  );
}
