/**
 * Compact counts for the leads desk. Renders the numbers from countExpiredBook and nothing else.
 */

import { createElement, type ReactNode } from "react";
import type { ExpiredBookCounts, ExpiredRegionCounts } from "./expired-book.ts";

const kicker = "text-xs font-semibold tracking-widest text-[#7A5B2B] uppercase";
const labelClass = "text-xs tracking-widest text-shale uppercase";
const valueClass = "mt-0.5 text-sm tabular-nums text-coal";

function countCell(name: string, n: number, key: string) {
  return createElement(
    "div",
    { key },
    createElement("dt", { className: labelClass }, name),
    createElement(
      "dd",
      { className: valueClass, "data-count": key },
      String(n),
    ),
  );
}

function regionCells(region: ExpiredRegionCounts, prefix: string) {
  return [
    countCell("Canada", region.ca, `${prefix}ca`),
    countCell("United States", region.us, `${prefix}us`),
    countCell("Other", region.other, `${prefix}other`),
  ];
}

function group(title: string, cells: ReactNode[], key: string) {
  return createElement(
    "div",
    { key },
    createElement("p", { className: "text-xs text-shale" }, title),
    createElement(
      "dl",
      { className: "mt-1 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4" },
      cells,
    ),
  );
}

export function ExpiredBookCounts({ counts }: { counts: ExpiredBookCounts }) {
  return createElement(
    "div",
    {
      className: "mb-4 border border-line bg-paper p-3",
      "data-expired-book": "counts",
    },
    createElement("p", { className: kicker }, "Expired cards"),
    createElement(
      "div",
      { className: "mt-2 grid gap-3" },
      group(
        "Whole book",
        [
          countCell("Expired", counts.expired, "expired"),
          countCell("Archived", counts.archived, "archived"),
          countCell("Last 14 days", counts.last14Days, "last14Days"),
          countCell("Last 30 days", counts.last30Days, "last30Days"),
          ...regionCells(counts.region, "region-"),
        ],
        "all",
      ),
      group(
        "Verified email",
        [
          countCell("Expired", counts.verifiedEmail, "verifiedEmail"),
          countCell(
            "Archived",
            counts.verifiedEmailArchived,
            "verifiedEmailArchived",
          ),
          countCell(
            "Last 14 days",
            counts.verifiedEmailLast14Days,
            "verifiedEmailLast14Days",
          ),
          countCell(
            "Last 30 days",
            counts.verifiedEmailLast30Days,
            "verifiedEmailLast30Days",
          ),
          ...regionCells(counts.verifiedEmailRegion, "verified-"),
        ],
        "verified",
      ),
    ),
  );
}
