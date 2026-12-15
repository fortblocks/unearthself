import { createFileRoute } from "@tanstack/react-router";
import { VenueRentalsPage } from "@/components/basecamp/VenueRentalsPage";
import { offeringById } from "@/data/basecampOfferings";

const summary = offeringById("venue")?.summary ?? "";

export const Route = createFileRoute("/basecamp/venue-rentals")({
  component: VenueRoute,
  head: () => ({
    meta: [
      { title: "Private Venue Rentals - Unearth Self" },
      { name: "description", content: summary },
    ],
  }),
});

function VenueRoute() {
  return (
    <main className="bg-coal text-fossil">
      <VenueRentalsPage />
    </main>
  );
}
