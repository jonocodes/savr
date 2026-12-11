import { createFileRoute, lazyRouteComponent } from "@tanstack/react-router";

export const Route = createFileRoute("/corstest")({
  component: lazyRouteComponent(() => import("~/components/CorsTestScreen")),
  ssr: false,
});
