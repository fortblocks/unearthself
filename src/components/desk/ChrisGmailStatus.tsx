import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  disconnectChrisGmail,
  getChrisGmailDeskStatus,
  issueChrisGmailCsrf,
  type ChrisGmailDeskStatus,
} from "@/lib/desk-gmail";

const outlineClass =
  "inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xs border border-line-strong px-4 text-sm font-semibold text-coal hover:border-coal";

export function ChrisGmailStatus({
  compact = false,
  onStatus,
}: {
  compact?: boolean;
  onStatus?: (status: ChrisGmailDeskStatus) => void;
}) {
  const [status, setStatus] = useState<ChrisGmailDeskStatus | null>(null);
  const [busy, setBusy] = useState(false);

  async function reload() {
    try {
      const next = await getChrisGmailDeskStatus();
      setStatus(next);
      onStatus?.(next);
    } catch {
      const next = { state: "not-connected" as const, label: "Not connected" as const };
      setStatus(next);
      onStatus?.(next);
    }
  }

  useEffect(() => {
    void reload();
  }, []);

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
  if (compact) {
    return (
      <p className="text-sm text-coal" data-google-status="compact" role="status">
        {label}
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
      </p>
    </div>
  );
}
