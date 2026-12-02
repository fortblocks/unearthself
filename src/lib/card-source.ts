/** Where a lead card came from. No Hunter, no KV, no network. */

export function cardSource(company: { source?: string; scoutBatch?: string }): "scout" | "hunter" | "hand" {
  if (company.source === "hunter" || company.source === "scout" || company.source === "hand") return company.source;
  if (/^\d{4}-\d{2}-\d{2}$/.test(company.scoutBatch ?? "")) return "scout";
  return "hand";
}
