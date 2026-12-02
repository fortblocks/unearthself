/**
 * Client-safe Hunter desk server functions.
 * Top level imports nothing Node-only. Handlers load the server modules.
 */

import { createServerFn } from "@tanstack/react-start";
import type { DncReason } from "@/lib/hunter-phase";

export const getHunterDesk = createServerFn({ method: "GET" }).handler(async () => {
  const { requireStaffSession } = await import("@/lib/staff-session");
  const { readHunterDesk } = await import("@/lib/leads-hunter");
  await requireStaffSession();
  return readHunterDesk();
});

export const signHunterSegment = createServerFn({ method: "POST" })
  .validator((data: { confirm?: boolean }) => data)
  .handler(async () => {
    const { requireStaffSession } = await import("@/lib/staff-session");
    const { signHunterCampaign } = await import("@/lib/leads-hunter");
    await requireStaffSession();
    return signHunterCampaign();
  });

export const setHunterPaused = createServerFn({ method: "POST" })
  .validator((data: { paused: boolean }) => data)
  .handler(async ({ data }) => {
    const { requireStaffSession } = await import("@/lib/staff-session");
    const { writeHunterPaused } = await import("@/lib/leads-hunter");
    await requireStaffSession();
    return writeHunterPaused(data.paused === true);
  });

const DNC_REASONS = new Set<DncReason>(["unsubscribe", "dont-contact", "lost", "skipped"]);

export const addDoNotContact = createServerFn({ method: "POST" })
  .validator((data: { domain: string; email?: string; reason: DncReason; today: string }) => data)
  .handler(async ({ data }) => {
    const { requireStaffSession } = await import("@/lib/staff-session");
    const { appendDoNotContact } = await import("@/lib/leads-hunter");
    await requireStaffSession();
    if (!DNC_REASONS.has(data.reason)) throw new Error("Unknown do-not-contact reason");
    await appendDoNotContact({
      domain: data.domain,
      email: data.email ?? "",
      reason: data.reason,
      today: data.today,
    });
    return { ok: true as const };
  });

export const approveAndQueueForCoco = createServerFn({ method: "POST" })
  .validator((data: { cardId: string; rewrite?: boolean }) => data)
  .handler(async ({ data }) => {
    const { requireStaffSession } = await import("@/lib/staff-session");
    const { approveAndQueueForCoco: queueForCoco } = await import("@/lib/hunter-outreach");
    const session = await requireStaffSession();
    return queueForCoco({ cardId: data.cardId, queuedBy: session.email, rewrite: data.rewrite === true });
  });

export const saveCocoDraftEdit = createServerFn({ method: "POST" })
  .validator((data: { cardId: string; touch: number; subject: string; body: string }) => data)
  .handler(async ({ data }) => {
    const { requireStaffSession } = await import("@/lib/staff-session");
    const { saveCocoDraftEdit: saveDraftEdit } = await import("@/lib/hunter-outreach");
    await requireStaffSession();
    return saveDraftEdit(data);
  });

export const approveWording = createServerFn({ method: "POST" })
  .validator((data: { cardId: string; subject: string; body: string }) => data)
  .handler(async ({ data }) => {
    const { requireStaffSession } = await import("@/lib/staff-session");
    const { approveWording: approveCardWording } = await import("@/lib/hunter-outreach");
    await requireStaffSession();
    return approveCardWording(data);
  });

export const withdrawWording = createServerFn({ method: "POST" })
  .validator((data: { cardId: string }) => data)
  .handler(async ({ data }) => {
    const { requireStaffSession } = await import("@/lib/staff-session");
    const { withdrawWording: withdrawCardWording } = await import("@/lib/hunter-outreach");
    await requireStaffSession();
    return withdrawCardWording(data);
  });

export const getCocoCard = createServerFn({ method: "POST" })
  .validator((data: { cardId: string }) => data)
  .handler(async ({ data }) => {
    const { requireStaffSession } = await import("@/lib/staff-session");
    const { readCocoCard } = await import("@/lib/hunter-outreach");
    await requireStaffSession();
    return readCocoCard(data.cardId);
  });

export { createStaffTestCardOnDesk } from "@/lib/hunter-staff-desk";
