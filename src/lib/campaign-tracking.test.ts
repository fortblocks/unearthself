import assert from "node:assert/strict";
import test from "node:test";
import {
  assignCopyVariants,
  campaignFromQuery,
  draftTrackingFields,
  geoBucket,
  headcountBand,
  hookQuality,
  performanceReadout,
  tagsForCard,
  type TrackedCompany,
} from "./campaign-tracking.ts";

function tracked(partial: Partial<TrackedCompany> & Pick<TrackedCompany, "campaignId" | "copyVariantId">): TrackedCompany {
  return {
    segment: partial.campaignId.replace(/^brief:/, ""),
    geoBucket: "AB",
    headcountBand: "51-200",
    hookQuality: "strong",
    contactReady: true,
    sent: false,
    replied: false,
    positiveReply: false,
    booked: false,
    bounced: false,
    optOut: false,
    negativeReply: false,
    ...partial,
  };
}

test("tags record campaign, geography, headcount band, hook quality, and the variant id", () => {
  assert.equal(headcountBand(10), "<11");
  assert.equal(headcountBand(11), "11-50");
  assert.equal(headcountBand(200), "51-200");
  assert.equal(headcountBand(500), "201-500");
  assert.equal(headcountBand(2000), "501-2000");
  assert.equal(headcountBand(2001), ">2000");
  assert.equal(headcountBand(null), "unknown");
  assert.equal(geoBucket({ place: "Calgary, Alberta, Canada" }), "AB");
  assert.equal(geoBucket({ place: "Toronto, Ontario, Canada" }), "RoC");
  assert.equal(geoBucket({ place: "Seattle, WA", country: "United States" }), "US");
  assert.equal(geoBucket({ place: "Mexico City, Mexico" }), "unknown");
  assert.deepEqual(campaignFromQuery("campaign:tech|queue:canada|brief:ca-bcorp"), {
    campaignId: "brief:ca-bcorp",
    segment: "ca-bcorp",
  });

  const tags = tagsForCard(
    {
      place: "Vancouver, British Columbia, Canada",
      apolloCountry: "Canada",
      apolloHeadcount: "80",
      lineage: { query: "campaign:tech|queue:canada|brief:tech" },
      hook: { text: "They raised a round.", sourceUrl: "https://example.com/news", sourceDate: "2026-12-01" },
    },
    "us-v1-values",
  );
  assert.equal(tags.campaignId, "brief:tech");
  assert.equal(tags.segment, "tech");
  assert.equal(tags.geoBucket, "RoC");
  assert.equal(tags.headcountBand, "51-200");
  assert.equal(tags.hookQuality, "strong");
  assert.equal(tags.copyVariantId, "us-v1-values");
  assert.deepEqual(draftTrackingFields(tags), {
    campaignId: "brief:tech",
    segment: "tech",
    geoBucket: "RoC",
    headcountBand: "51-200",
    hookQuality: "strong",
    variantId: "us-v1-values",
  });
  assert.equal(hookQuality({ hook: { text: "A fact." } }), "basic");
  assert.equal(hookQuality({ noFact: true, hook: { text: "A fact.", sourceUrl: "https://example.com", sourceDate: "2026-12-01" } }), "none");
  assert.equal(hookQuality({}), "none");
});

test("variants rotate evenly inside a campaign and geography, and no-hook uses the -nh set", () => {
  const rows = assignCopyVariants([
    { campaignId: "brief:tech", geoBucket: "US", hookQuality: "strong" as const },
    { campaignId: "brief:tech", geoBucket: "US", hookQuality: "none" as const },
    { campaignId: "brief:tech", geoBucket: "US", hookQuality: "strong" as const },
    { campaignId: "brief:tech", geoBucket: "US", hookQuality: "strong" as const },
    { campaignId: "brief:tech", geoBucket: "AB", hookQuality: "strong" as const },
    { campaignId: "brief:ca-bcorp", geoBucket: "US", hookQuality: "strong" as const },
    { campaignId: "brief:tech", geoBucket: "US", hookQuality: "none" as const },
  ]);
  assert.deepEqual(
    rows.map((row) => row.copyVariantId),
    ["us-v1-values", "us-v1-values-nh", "us-v2-direct", "us-v3-question", "us-v1-values", "us-v1-values", "us-v2-direct-nh"],
  );
});

test("the readout counts contact-ready, sent, replied, and booked, and withholds a winner until the samples are met", () => {
  const beforeSends = performanceReadout([
    tracked({ campaignId: "brief:tech", copyVariantId: "us-v1-values", contactReady: true, hookQuality: "strong" }),
    tracked({ campaignId: "brief:tech", copyVariantId: "no-hook", contactReady: false, hookQuality: "none" }),
  ]);
  assert.equal(beforeSends.byCampaign[0]?.contactReady, 1);
  assert.equal(beforeSends.byCampaign[0]?.companies, 2);
  assert.equal(beforeSends.byVariant.find((row) => row.key.endsWith("us-v1-values"))?.contactReady, 1);
  assert.match(beforeSends.notes.join(" "), /contact-ready rate and strong-hook rate only/);

  const thin = performanceReadout([
    tracked({ campaignId: "brief:tech", copyVariantId: "us-v1-values", sent: true, positiveReply: true }),
  ]);
  assert.match(thin.notes.join(" "), /Reply rates wait until 50/);
  assert.match(thin.notes.join(" "), /not compared until each has 20 sends/);

  const arm = (variantId: string, positive: number, rest: number): TrackedCompany[] => [
    ...Array.from({ length: positive }, () =>
      tracked({ campaignId: "brief:energy", copyVariantId: variantId, sent: true, replied: true, positiveReply: true }),
    ),
    ...Array.from({ length: rest }, () => tracked({ campaignId: "brief:energy", copyVariantId: variantId, sent: true })),
  ];
  const winner = performanceReadout([...arm("us-v1-values", 10, 10), ...arm("us-v2-direct", 4, 16), ...arm("us-v3-question", 2, 18)]);
  assert.match(winner.notes.join(" "), /variant us-v1-values leads by 30.0 points/);
  assert.equal(winner.byCampaign.find((row) => row.key === "brief:energy")?.sent, 60);
  assert.equal(winner.byCampaign.find((row) => row.key === "brief:energy")?.positiveReply, 16);
  assert.equal(winner.byCampaign.find((row) => row.key === "brief:energy")?.booked, 0);

  const tied = performanceReadout([...arm("us-v1-values", 10, 10), ...arm("us-v2-direct", 10, 10), ...arm("us-v3-question", 8, 12)]);
  assert.match(tied.notes.join(" "), /no clear winner/);

  const bounces = Array.from({ length: 100 }, (_, index) =>
    tracked({ campaignId: "brief:prof", copyVariantId: "us-v1-values", sent: true, bounced: index < 5 }),
  );
  assert.equal(performanceReadout(bounces).notes.some((note) => note.includes("bounce rate")), false);
  bounces[5] = tracked({ campaignId: "brief:prof", copyVariantId: "us-v1-values", sent: true, bounced: true });
  assert.match(performanceReadout(bounces).notes.join(" "), /bounce rate is over 5%/);

  const optOuts = Array.from({ length: 100 }, (_, index) =>
    tracked({
      campaignId: "brief:ab-drive",
      copyVariantId: "us-v2-direct",
      sent: true,
      optOut: index < 2,
      negativeReply: index === 2,
    }),
  );
  assert.equal(performanceReadout(optOuts).notes.some((note) => note.includes("opt-outs")), false);
  optOuts[3] = tracked({ campaignId: "brief:ab-drive", copyVariantId: "us-v2-direct", sent: true, negativeReply: true });
  assert.match(performanceReadout(optOuts).notes.join(" "), /opt-outs plus negative replies are over 3%/);
});
