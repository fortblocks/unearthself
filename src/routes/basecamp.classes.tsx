import { createFileRoute } from "@tanstack/react-router";
import { ClassesPage } from "@/components/basecamp/ClassesPage";
import { offeringById } from "@/data/basecampOfferings";

const summary = offeringById("classes")?.summary ?? "";

export const Route = createFileRoute("/basecamp/classes")({
  component: ClassesRoute,
  head: () => ({
    meta: [
      { title: "Classes & Workshops - Unearth Self" },
      { name: "description", content: summary },
    ],
  }),
});

function ClassesRoute() {
  return (
    <main className="bg-coal text-fossil">
      <ClassesPage />
    </main>
  );
}
