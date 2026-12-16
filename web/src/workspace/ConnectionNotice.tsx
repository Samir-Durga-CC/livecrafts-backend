import { useEffect, useState } from "react";

export function useOffline() {
  const [offline, setOffline] = useState(!navigator.onLine);
  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return offline;
}

export function ConnectionNotice({ detail, retry }: { detail: string; retry: () => void }) {
  return <div className="connection-notice" role="status">
    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
      <path d="M3 3l18 18M2 8a15 15 0 0 1 3-2m4-1a15 15 0 0 1 13 3M5 12a10 10 0 0 1 4-2m5 0a10 10 0 0 1 5 2M8 16a6 6 0 0 1 7-1M12 20h.01"/>
    </svg>
    <strong>Not connected</strong>
    <span>{detail}</span>
    <button type="button" className="btn sm" onClick={retry}>Try again</button>
  </div>;
}
