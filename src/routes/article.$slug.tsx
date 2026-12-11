import { createFileRoute, lazyRouteComponent } from "@tanstack/react-router";

export const Route = createFileRoute("/article/$slug")({
  component: lazyRouteComponent(() => import("../components/ArticleScreen")),
  ssr: false,
});
