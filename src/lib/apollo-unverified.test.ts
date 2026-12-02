import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { APOLLO_EMAIL_NOT_VERIFIED } from "./apollo.ts";
import { countApolloUnverified } from "./apollo-unverified.ts";
import type { Company } from "./lead-score.ts";

function company(partial: Partial<Company> & { id: string }): Company {
  return {
    id: partial.id,
    org: partial.org ?? "Northwind Example",
    domain: partial.domain ?? `${partial.id}.example`,
    city: "Calgary",
    industry: "energy",
    sizeBand: "80-800",
    sourceUrl: "https://northwind.example/about",
    why: "Research card.",
    whySources: [{ url: "https://northwind.example/about", label: "About" }],
    buyerName: "Ada North",
    buyerTitle: "People lead",
    email: partial.email ?? "",
    emailSource: partial.emailSource ?? "",
    timingNote: "",
    timingScore: 0,
    status: "watch",
    filedLeadId: "",
    draftSubject: "",
    draftBody: "",
    lastTouch: "",
    scoutBatch: "",
    review: "unreviewed",
    filedOn: "2026-12-01",
    place: "Calgary, Alberta, Canada",
    fieldSources: partial.fieldSources,
    isTestCard: partial.isTestCard,
    cardFlags: partial.cardFlags ?? [APOLLO_EMAIL_NOT_VERIFIED],
  };
}

describe("apollo unverified count", () => {
  test("counts flagged cards and a second sourced address, and skips staff tests", () => {
    const counts = countApolloUnverified([
      company({ id: "blank" }),
      company({ id: "apollo-only", email: "ada@northwind.example", emailSource: "Apollo" }),
      company({ id: "page", email: "ada@northwind.example", emailSource: "https://northwind.example/team" }),
      company({
        id: "public-field",
        email: "ada@northwind.example",
        emailSource: "Apollo",
        fieldSources: { email: { via: "Public page", url: "https://northwind.example/team", seenOn: "2026-12-01" } },
      }),
      company({ id: "staff", email: "ada@northwind.example", emailSource: "https://northwind.example/team", isTestCard: true }),
      company({ id: "other", cardFlags: [], email: "ada@northwind.example", emailSource: "https://northwind.example/team" }),
    ]);
    assert.equal(counts.flagged, 4);
    assert.equal(counts.withOtherAddress, 2);
  });
});
