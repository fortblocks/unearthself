import * as Popover from "@radix-ui/react-popover";
import { DeskStat } from "@/components/desk/DeskStat";
import type { ExpiredBookCounts } from "@/lib/expired-book";
import { deskButtonClass, deskLabelClass } from "@/lib/desk-styles";
import { expiredCaption, formatCount } from "@/lib/desk-view";

/**
 * The four desk tiles (CO-10, spec §7.3). Counts cover the whole book, not the filtered list.
 * 2 × 2 below xl, four across from xl (1280+, B1-03). The old `data-count` cells stay as hidden <data> elements.
 */
export function DeskTiles({
  ready,
  waiting,
  heldNoEmail,
  expired,
}: {
  ready: number | null;
  waiting: number | null;
  heldNoEmail: number | null;
  expired: ExpiredBookCounts | null;
}) {
  const caption = expired ? expiredCaption(expired) : null;
  const value = (n: number | null) => (n == null ? null : formatCount(n));
  return (
    <div className="grid grid-cols-2 gap-4 xl:grid-cols-4" aria-label="Desk counts" role="group">
      <DeskStat label="Ready to send" value={value(ready)} hint="Consent complete, letter checked" />
      <DeskStat label="Waiting on Coco" value={value(waiting)} hint="Coco is drafting or checking" />
      <div className="contents" data-held-no-email="count">
        <DeskStat label="Held, no email" value={value(heldNoEmail)} hint="Kept off the desk until an email is found" />
      </div>
      <DeskStat
        label="Expired cards"
        value={expired ? formatCount(expired.expired) : null}
        hint={
          caption ? (
            <>
              <span className="block truncate">{caption.line1}</span>
              {/* Line 2 wraps: touch can't open the title tooltip (B1-05). */}
              <span className="block [text-wrap:pretty]">{caption.line2}</span>
            </>
          ) : undefined
        }
        hintTitle={caption?.full}
      >
        {expired ? (
          <>
            <VerifiedEmail counts={expired} />
            <HiddenCounts counts={expired} />
          </>
        ) : null}
      </DeskStat>
    </div>
  );
}

function VerifiedEmail({ counts }: { counts: ExpiredBookCounts }) {
  const rows: Array<[string, number]> = [
    ["Archived", counts.verifiedEmailArchived],
    ["Last 14 days", counts.verifiedEmailLast14Days],
    ["Last 30 days", counts.verifiedEmailLast30Days],
    ["Canada", counts.verifiedEmailRegion.ca],
    ["United States", counts.verifiedEmailRegion.us],
    ["Other", counts.verifiedEmailRegion.other],
  ];
  return (
    <Popover.Root>
      <Popover.Trigger className={deskButtonClass("tertiary", "-mx-3 -mb-3 justify-self-start text-xs underline")}>
        Verified email {formatCount(counts.verifiedEmail)}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content sideOffset={4} align="start" className="desk-reveal z-20 w-64 border border-line bg-paper p-4 text-sm shadow-sm">
          <p className={deskLabelClass}>Verified email · expired</p>
          <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
            {rows.map(([label, n]) => (
              <div key={label} className="contents">
                <dt className="text-shale">{label}</dt>
                <dd className="text-right tabular-nums text-coal">{formatCount(n)}</dd>
              </div>
            ))}
          </dl>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Keeps the data-count hooks from the old ExpiredBookCounts block. */
function HiddenCounts({ counts }: { counts: ExpiredBookCounts }) {
  const cells: Array<[string, number]> = [
    ["expired", counts.expired],
    ["archived", counts.archived],
    ["last14Days", counts.last14Days],
    ["last30Days", counts.last30Days],
    ["region-ca", counts.region.ca],
    ["region-us", counts.region.us],
    ["region-other", counts.region.other],
    ["verifiedEmail", counts.verifiedEmail],
    ["verifiedEmailArchived", counts.verifiedEmailArchived],
    ["verifiedEmailLast14Days", counts.verifiedEmailLast14Days],
    ["verifiedEmailLast30Days", counts.verifiedEmailLast30Days],
    ["verified-ca", counts.verifiedEmailRegion.ca],
    ["verified-us", counts.verifiedEmailRegion.us],
    ["verified-other", counts.verifiedEmailRegion.other],
  ];
  return (
    <div hidden data-expired-book="counts">
      {cells.map(([key, n]) => (
        <data key={key} value={n} data-count={key}>
          {n}
        </data>
      ))}
    </div>
  );
}
