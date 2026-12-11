import { ArrowBack } from "@mui/icons-material";
import { createFileRoute, lazyRouteComponent, useNavigate } from "@tanstack/react-router";

// Split out of the main bundle: only reached from Preferences.
const DiagnosticsScreen = lazyRouteComponent(() => import("~/components/DiagnosticsScreen"));

export const Route = createFileRoute("/diagnostics")({
  component: DiagnosticsPage,
  ssr: false,
});

function DiagnosticsPage() {
  const navigate = useNavigate();
  return (
    <>
      <ArrowBack onClick={() => navigate({ to: "/" })} />
      <DiagnosticsScreen />
    </>
  );
}
