import { createFileRoute } from "@tanstack/react-router";
import { BasecampLanding } from "@/components/basecamp/BasecampLanding";
import { HERO_SENTENCE } from "@/data/basecampCopy";

export const Route = createFileRoute("/basecamp/")({
  component: BasecampPage,
  head: () => ({
    meta: [
      { title: "Basecamp - Unearth Self" },
      {
        name: "description",
        content: HERO_SENTENCE,
      },
    ],
  }),
});

function BasecampPage() {
  return (
    <main className="bg-coal text-fossil">
      <BasecampLanding />
    </main>
  );
}
