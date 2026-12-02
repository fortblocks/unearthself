import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { cocoStage, stageLabel, type OutreachRecord } from "./hunter-outreach.ts";
import type { Company } from "./lead-score.ts";

const now = Date.parse("2026-12-02T15:00:00.000Z");

function company(partial: Partial<Company> & { id: string }): Company {
  return {
    id: partial.id,
    org: partial.org ?? "Northwind Example",
    domain: `${partial.id}.example`,
    city: "Calgary",
    industry: "energy",
    sizeBand: "80-800",
    sourceUrl: "https://northwind.example/about",
    why: "Research card.",
    whySources: [{ url: "https://northwind.example/about", label: "About" }],
    buyerName: "Ada North",
    buyerTitle: "People lead",
    email: "ada@northwind.example",
    emailSource: "https://northwind.example/team",
    timingNote: "",
    timingScore: 0,
    status: "watch",
    filedLeadId: "",
    draftSubject: "",
    draftBody: "",
    lastTouch: "",
    scoutBatch: "",
    review: partial.review ?? "approved",
    filedOn: "2026-12-01",
    place: "Calgary, Alberta, Canada",
    pipeline: partial.pipeline,
    cocoDraft: partial.cocoDraft,
  };
}

function record(partial: Partial<OutreachRecord> & { cardId: string }): OutreachRecord {
  return { touches: 0, events: [], ...partial };
}

describe("lead stage mapping", () => {
  test("old stored states read as the eight Coco stages", () => {
    const approved = company({ id: "approved", review: "approved" });
    assert.equal(cocoStage(approved, null, now), "queued");
    assert.equal(
      cocoStage(approved, record({ cardId: "approved", drafts: { "1": { subject: "S", body: "B" } } }), now),
      "draft-ready",
    );
    assert.equal(
      cocoStage(
        approved,
        record({
          cardId: "approved",
          sendApproved: { eventId: "e", touch: 1, subject: "S", body: "B", at: new Date(now).toISOString() },
          drafts: { "1": { subject: "S", body: "B" } },
        }),
        now,
      ),
      "draft-ready",
    );
    assert.equal(cocoStage(company({ id: "lost", pipeline: "lost" }), record({ cardId: "lost", touches: 1 }), now), "lost");
    assert.equal(cocoStage(company({ id: "won", pipeline: "won" }), record({ cardId: "won" }), now), "won");
    assert.equal(cocoStage(company({ id: "booked" }), record({ cardId: "booked", bookedAt: new Date(now).toISOString() }), now), "booked");
    assert.equal(cocoStage(company({ id: "fresh", review: "unreviewed" }), null, now), "queued");
    assert.equal(
      cocoStage(company({ id: "opted" }), record({ cardId: "opted", touches: 1, optedOutAt: new Date(now).toISOString() }), now),
      "lost",
    );
    assert.equal(
      cocoStage(company({ id: "bounced" }), record({ cardId: "bounced", touches: 1, bouncedAt: new Date(now).toISOString() }), now),
      "sent",
    );
    assert.equal(cocoStage(company({ id: "wait", cocoDraft: "pending" }), record({ cardId: "wait" }), now), "queued");
    assert.equal(
      cocoStage(
        company({ id: "claim" }),
        record({ cardId: "claim", drafts: { "1": { claim: { eventId: "e", at: new Date(now).toISOString() } } } }),
        now,
      ),
      "drafting",
    );
    assert.equal(stageLabel("draft-ready", null), "Draft ready");
    assert.equal(stageLabel("queued", null), "Queued");
  });
});
