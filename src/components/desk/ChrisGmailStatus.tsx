import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { disconnectChrisGmail, getChrisGmailDeskStatus, issueChrisGmailCsrf } from "@/lib/desk-gmail";
import { GMAIL_STATUS_UNKNOWN, GMAIL_UNKNOWN_DETAIL, type DeskGmailStatus } from "@/lib/desk-gmail-status";

const outlineClass =
  "inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xs border border-line-strong px-4 text-sm font-semibold text-coal hover:border-coal";

/**
 * Chris's Google status, loaded once on mount. A load that throws is "unknown", never "Not connected" (CO-10).
 * Until the server stops swallowing its own read errors, "unknown" only fires on failures the client sees.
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

export function ChrisGmailStatus({
  compact = false,
  onStatus,
}: {
  compact?: boolean;
  onStatus?: (status: DeskGmailStatus) => void;
}) {
  const { status, reload } = useChrisGmailStatus(onStatus);
  const [busy, setBusy] = useState(false);

  async function disconnect() {
    setBusy(true);
    try {
      const issued = await issueChrisGmailCsrf();
      if (!issued.ok) {
        toast(issued.error === "unauthorized" ? "Unauthorized" : "Could not disconnect Google.");
        return;
      }
      const result = await disconnectChrisGmail({ data: { csrfToken: issued.token } });
      if (!result.ok) {
        toast(result.error === "unauthorized" ? "Unauthorized" : "Could not disconnect Google.");
        return;
      }
      await reload();
    } catch {
      toast("Could not disconnect Google.");
    } finally {
      setBusy(false);
    }
  }

  const label = status?.label ?? "";
  const unknown = status?.state === "unknown";
  if (compact) {
    return (
      <p className="text-sm text-coal" data-google-status="compact" role="status">
        {label}
        {unknown ? ` ${GMAIL_UNKNOWN_DETAIL}` : ""}
      </p>
    );
  }
  return (
    <div className="grid gap-2" data-google-status="desk">
      <a className={outlineClass} href="/api/oauth/google/start">
        Connect Google
      </a>
      <Button type="button" variant="outline" disabled={busy} onClick={() => void disconnect()}>
        Disconnect Google
      </Button>
      <p className="text-sm text-coal" role="status">
        {label}
        {unknown ? ` ${GMAIL_UNKNOWN_DETAIL}` : ""}
      </p>
      {unknown ? (
        <Button type="button" variant="outline" onClick={() => void reload()}>
          Refresh
        </Button>
      ) : null}
    </div>
  );
}
