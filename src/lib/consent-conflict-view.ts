import { createElement, useState, type FormEvent, type ReactNode } from "react";
import { resolveLeadConsentConflict } from "./leads-api.ts";
import {
  findingForConflict,
  openConflicts,
  readConsentConflicts,
  sendBlockedByConflict,
  type ConsentConflict,
} from "./consent-conflict.ts";
import type { Company, LeadConsent } from "./lead-score.ts";

function fieldLine(consent: LeadConsent | undefined) {
  if (!consent) return "No consent record.";
  if (consent.country === "United States") {
    return `Country United States. State ${consent.state}. Writer ${consent.writer ?? ""}. Recorded ${consent.recordedAt ?? ""}.`;
  }
  return [
    `Country Canada.`,
    `Source ${consent.emailSource || consent.publishedEmailUrl || ""}.`,
    `Date ${consent.checkedOn}.`,
    `No unsolicited statement ${consent.noUnsolicitedStatement}.`,
    `Role ${consent.roleFit}.`,
    `Writer ${consent.writer ?? ""}.`,
    `Recorded ${consent.recordedAt ?? ""}.`,
  ].join(" ");
}

function Finding({ conflict, company }: { conflict: ConsentConflict; company: Company }) {
  const finding = findingForConflict(company.consentPendingReview, conflict);
  if (!finding) return createElement("p", { className: "text-sm text-coal" }, "The Archer finding is not on this card.");
  return createElement(
    "div",
    { "data-conflict-finding": conflict.id },
    createElement("p", { className: "text-sm text-coal" }, `Source ${finding.sourceUrl}`),
    createElement("p", { className: "text-sm text-coal" }, `Quote ${finding.quote}`),
    createElement("p", { className: "text-sm text-coal" }, `Date ${finding.checkedOn}`),
    createElement("p", { className: "text-sm text-coal" }, `Writer ${finding.writer}`),
    createElement("p", { className: "text-sm text-coal" }, `Recorded ${finding.recordedAt}`),
    createElement("p", { className: "text-sm text-coal" }, `Narrows ${finding.narrows ? "yes" : "no"}`),
  );
}

/** Both records, side by side. Resolve needs a reason. There is no force-send. */
export function ConsentConflictPanel({ company, onResolved }: { company: Company; onResolved: () => void }) {
  const [reason, setReason] = useState("");
  const [resolution, setResolution] = useState<"keep human record" | "new staff check">("keep human record");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  if (!sendBlockedByConflict(company)) return null;
  let conflicts: ConsentConflict[] = [];
  try {
    conflicts = openConflicts(readConsentConflicts(company));
  } catch {
    return createElement(
      "p",
      { className: "text-sm text-coal", "data-conflict-unreadable": "true" },
      "Send blocked: consent conflict. The conflict record could not be read.",
    );
  }
  if (conflicts.length === 0) return null;
  const blocks: ReactNode[] = [
    createElement("p", { className: "text-sm font-semibold text-coal" }, "Send blocked: consent conflict"),
  ];
  for (const conflict of conflicts) {
    blocks.push(
      createElement(
        "div",
        { key: conflict.id, className: "grid gap-3 md:grid-cols-2", "data-conflict-id": conflict.id },
        createElement(
          "div",
          null,
          createElement("p", { className: "text-xs tracking-widest text-[#7A5B2B] uppercase" }, "Human record"),
          createElement("p", { className: "mt-1 text-sm text-coal" }, fieldLine(company.consent)),
        ),
        createElement(
          "div",
          null,
          createElement("p", { className: "text-xs tracking-widest text-[#7A5B2B] uppercase" }, "Archer finding"),
          createElement(Finding, { conflict, company }),
          createElement("p", { className: "mt-1 text-sm text-coal" }, `Differs: ${conflict.fields.join(", ")}`),
        ),
        createElement(
          "form",
          {
            className: "grid gap-2 md:col-span-2",
            "data-conflict-resolve": "true",
            onSubmit: (event: FormEvent) => {
              event.preventDefault();
              if (!reason.trim() || pending) return;
              setPending(true);
              void resolveLeadConsentConflict({
                data: { cardId: company.id, conflictId: conflict.id, resolution, reason },
              }).then((result) => {
                setPending(false);
                if (!result.ok) {
                  setError(result.error);
                  return;
                }
                setReason("");
                setError("");
                onResolved();
              });
            },
          },
          createElement(
            "label",
            { className: "grid gap-1 text-sm text-coal", htmlFor: `resolve-${conflict.id}` },
            "Reason",
            createElement("textarea", {
              id: `resolve-${conflict.id}`,
              className: "min-h-16 border border-line bg-paper p-2 text-sm text-coal",
              value: reason,
              onChange: (event: FormEvent<HTMLTextAreaElement>) => setReason(event.currentTarget.value),
            }),
          ),
          createElement(
            "label",
            { className: "grid gap-1 text-sm text-coal", htmlFor: `resolution-${conflict.id}` },
            "Resolution",
            createElement(
              "select",
              {
                id: `resolution-${conflict.id}`,
                className: "border border-line bg-paper p-2 text-sm text-coal",
                value: resolution,
                onChange: (event: FormEvent<HTMLSelectElement>) =>
                  setResolution(event.currentTarget.value as "keep human record" | "new staff check"),
              },
              createElement("option", { value: "keep human record" }, "keep human record"),
              createElement("option", { value: "new staff check" }, "new staff check"),
            ),
          ),
          createElement(
            "button",
            {
              type: "submit",
              className: "h-11 border border-line bg-paper px-3 text-sm font-semibold text-coal disabled:cursor-not-allowed disabled:bg-fossil disabled:text-[#7A5B2B]",
              disabled: pending || reason.trim().length === 0,
            },
            "Resolve conflict",
          ),
          error ? createElement("p", { className: "text-sm text-coal" }, error) : null,
        ),
      ),
    );
  }
  return createElement("div", { className: "grid gap-3 border border-line bg-fossil p-3", "data-consent-conflict": "open" }, ...blocks);
}
