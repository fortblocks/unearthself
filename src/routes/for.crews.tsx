import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/for/crews")({
  beforeLoad: () => {
    throw redirect({ to: "/for/families", statusCode: 301 });
  },
});
