import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/for/friends")({
  beforeLoad: () => {
    throw redirect({ to: "/for/private-groups", statusCode: 301 });
  },
});
