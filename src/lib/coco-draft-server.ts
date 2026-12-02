/**
 * Writes Coco's draft status onto the lead book. Not imported by the desk UI.
 */

import { advanceCocoDraft, type CocoDraftStatus } from "./coco-draft.ts";

export async function setCocoDraftStatus(cardId: string, next: CocoDraftStatus) {
  const { getRedisClient, loadBook, saveBook } = await import("./leads-book.ts");
  const redis = await getRedisClient();
  if (!redis || !cardId) return;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const fresh = await loadBook();
    if (fresh.storage !== "redis") return;
    const current = fresh.book.companies.find((company) => company.id === cardId);
    if (!current) return;
    const status = advanceCocoDraft(current.cocoDraft, next);
    if (status === current.cocoDraft) return;
    const companies = fresh.book.companies.map((company) => (company.id === cardId ? { ...company, cocoDraft: status } : company));
    await saveBook({ ...fresh.book, companies });
    const check = await loadBook();
    const after = check.book.companies.find((company) => company.id === cardId);
    if (!after || after.cocoDraft === status) return;
    if (next === "pending" && (after.cocoDraft === "drafted" || after.cocoDraft === "checked")) return;
  }
}
