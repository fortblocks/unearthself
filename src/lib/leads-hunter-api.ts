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
  .validator((data: { domain: string; email?: string; reason: DncReason; today: string; cardId?: string }) => data)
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
    if ((data.reason === "unsubscribe" || data.reason === "dont-contact") && data.cardId?.trim()) {
      try {
        const { recordCardOptOut } = await import("@/lib/lead-outcomes");
        await recordCardOptOut(data.cardId, data.domain);
      } catch (error) {
        console.error("[leads] outcome was not recorded", error instanceof Error ? error.name : "error");
      }
    }
    return { ok: true as const };
  });

export const redraftFlaggedDraft = createServerFn({ method: "POST" })
  .validator((data: { cardId: string }) => data)
  .handler(async ({ data }) => {
    const { requireStaffSession } = await import("@/lib/staff-session");
    const { redraftFlaggedDraft: redraft } = await import("@/lib/hunter-outreach");
    const session = await requireStaffSession();
    return redraft({ cardId: data.cardId, queuedBy: session.email });
  });

export const saveCocoDraftEdit = createServerFn({ method: "POST" })
  .validator((data: { cardId: string; touch: number; subject: string; body: string }) => data)
  .handler(async ({ data }) => {
    const { requireStaffSession } = await import("@/lib/staff-session");
    const { saveCocoDraftEdit: saveDraftEdit } = await import("@/lib/hunter-outreach");
    await requireStaffSession();
    return saveDraftEdit(data);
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
