import { Alert } from "@mui/material";
import { useTranslation } from "react-i18next";
import { coveragePercent } from "../utils/ai/summarization";

/**
 * Warns that a summary is based on only the start of the article (the text was
 * too long to read in full). Renders nothing when the summary covers all of it
 * — `coverage` absent or 1.
 */
export default function SummaryCoverageNotice({ coverage }: { coverage?: number }) {
  const { t } = useTranslation();
  if (coverage === undefined || coverage >= 1) return null;
  return (
    <Alert severity="warning" data-testid="summary-coverage-notice" sx={{ mb: 2 }}>
      {t("common.summaryPartialCoverage", { percent: coveragePercent(coverage) })}
    </Alert>
  );
}
