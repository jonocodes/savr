import { createFileRoute, lazyRouteComponent } from "@tanstack/react-router";

export const Route = createFileRoute("/prefs")({
  loader: async () => {
    const data = "ok";

    return data;
  },
  component: lazyRouteComponent(() => import("~/components/PreferenceScreen")),
  ssr: false,
});
