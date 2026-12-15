import { createFileRoute } from "@tanstack/react-router";
import { HostWorkshopPage } from "@/components/basecamp/HostWorkshopPage";
import { offeringById } from "@/data/basecampOfferings";

const summary = offeringById("host")?.summary ?? "";

export const Route = createFileRoute("/basecamp/host-a-workshop")({
  component: HostRoute,
  head: () => ({
    meta: [
      { title: "Host a Workshop - Unearth Self" },
      { name: "description", content: summary },
    ],
  }),
});

function HostRoute() {
  return (
    <main className="bg-coal text-fossil">
      <HostWorkshopPage />
    </main>
  );
}
