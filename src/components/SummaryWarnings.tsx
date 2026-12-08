import { Alert } from "@mui/material";
import { useTranslation } from "react-i18next";
import { summaryWarnings, type SummaryCompleteness } from "../utils/ai/summarization";

/** Shows summaryWarnings above a summary; renders nothing when it's complete. */
export default function SummaryWarnings(props: SummaryCompleteness) {
  const { t } = useTranslation();
  const warnings = summaryWarnings(t, props);
  if (warnings.length === 0) return null;
  return (
    <Alert severity="warning" data-testid="summary-warnings" sx={{ mb: 2 }}>
      {warnings.map((w) => (
        <div key={w}>{w}</div>
      ))}
    </Alert>
  );
}
