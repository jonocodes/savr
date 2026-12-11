import { createFileRoute, lazyRouteComponent } from "@tanstack/react-router";

export const Route = createFileRoute("/submit")({
  component: lazyRouteComponent(() => import("~/components/SubmitScreen")),
  ssr: false,
});
