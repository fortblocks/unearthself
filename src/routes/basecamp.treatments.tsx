import { createFileRoute, Link } from "@tanstack/react-router";
import { TreatmentMenu } from "@/components/basecamp/TreatmentMenu";
import { textLink } from "@/components/basecamp/linkStyles";
import { MENU_NOTE } from "@/data/basecampCopy";
import { offeringById } from "@/data/basecampOfferings";
import { TREATMENTS_HAVEN_LINE } from "@/data/basecampPages";

const summary = offeringById("treatments")?.summary ?? "";

export const Route = createFileRoute("/basecamp/treatments")({
  component: TreatmentsPage,
  head: () => ({
    meta: [
      { title: "Treatments & Thermal Circuit - Unearth Self" },
      { name: "description", content: summary },
    ],
  }),
});

function TreatmentsPage() {
  return (
    <main className="bg-coal text-fossil">
      <article className="px-6 pt-32 pb-20">
        <div className="mx-auto max-w-5xl">
          <p className="mb-4 text-[0.72rem] tracking-[0.28em] text-sandstone uppercase">Basecamp</p>
          <h1 className="font-display text-[clamp(2.4rem,6vw,4.6rem)] leading-[0.9] uppercase">
            Treatments & Thermal Circuit
          </h1>
          <p className="mt-6 max-w-3xl text-lg text-fossil/80">{summary}</p>
          <p className="mt-4 max-w-3xl text-fossil/60">{MENU_NOTE}</p>
          <div className="mt-14">
            <TreatmentMenu />
          </div>
          <p className="mt-16 text-lg">
            <Link to="/haven" className={textLink}>
              {TREATMENTS_HAVEN_LINE}
            </Link>
          </p>
        </div>
      </article>
    </main>
  );
}
