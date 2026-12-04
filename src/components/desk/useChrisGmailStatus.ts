import { useCallback, useEffect, useRef, useState } from "react";
import { getChrisGmailDeskStatus } from "@/lib/desk-gmail";
import { GMAIL_STATUS_UNKNOWN, type DeskGmailStatus } from "@/lib/desk-gmail-status";

/**
 * Leads desk only (CO-10, R-6). Chris's Google status, loaded on mount and on reload().
 * A load that throws is "unknown", never "Not connected". Until Engineering Lead's server change lands, "unknown"
 * only fires on failures the client sees. The shared ChrisGmailStatus (used by /admin/bots) is unchanged from main.
 */
export function useChrisGmailStatus(onStatus?: (status: DeskGmailStatus) => void) {
  const [status, setStatus] = useState<DeskGmailStatus | null>(null);
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;
  const reload = useCallback(async () => {
    let next: DeskGmailStatus;
    try {
      next = await getChrisGmailDeskStatus();
    } catch {
      next = GMAIL_STATUS_UNKNOWN;
    }
    setStatus(next);
    onStatusRef.current?.(next);
    return next;
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { status, reload };
}
