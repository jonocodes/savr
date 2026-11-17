import React, { useCallback, useEffect, useState, useMemo, useRef } from "react";
import DOMPurify from "dompurify";
import { useNavigate, useRouter } from "@tanstack/react-router";
import ReactMarkdown from "react-markdown";
import {
  Box,
  TextField,
  Typography,
  AppBar,
  Toolbar,
  IconButton,
  Container,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  LinearProgress,
  Paper,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  Chip,
  Collapse,
  Tooltip,
  Stack,
} from "@mui/material";
import { ArrowBack as ArrowBackIcon, Preview as PreviewIcon, ExpandMore as ExpandMoreIcon, ExpandLess as ExpandLessIcon, UploadFile as UploadFileIcon } from "@mui/icons-material";
import {
  AFTER_EXTERNAL_SAVE_ACTIONS,
  AfterExternalSaveAction,
  getSummaryProviderFromCookie,
  getSummaryCustomBaseUrlFromCookie,
  getApiKeyForProvider,
} from "~/utils/cookies";
import {
  summarizeText,
  buildSummarySettings,
  getProviderConfig,
  getEffectiveSummaryModel,
  type SummarizationProgress,
  type SummaryResult,
} from "~/utils/ai/summarization";
import { db } from "~/utils/db";
import { useRemoteStorage } from "./RemoteStorageProvider";
import ProxyHealthBanner from "./ProxyHealthBanner";
import SummaryWarnings from "./SummaryWarnings";
import { useSnackbar } from "notistack";
import { ingestHtml, ingestPdf, ingestImage } from "lib/src/ingestion";
import { trackCapture } from "~/utils/telemetry";
import type { Article } from "lib/src/models";
import { recordLog, errorMessage } from "~/utils/logging";
import {
  detectContentType,
  convertToHtml,
  CONTENT_TYPE_OPTIONS,
  type ContentTypeOption,
} from "lib/src/contentType";
import { useTranslation } from "react-i18next";

export default function SubmitScreen() {
  const { enqueueSnackbar } = useSnackbar();
  const { t } = useTranslation();

  const [dialogVisible, setDialogVisible] = useState(false);

  const [content, setContent] = useState<string>("");
  const [editTitle, setEditTitle] = useState<string>("");
  const [editAuthor, setEditAuthor] = useState<string>("");
  const [editUrl, setEditUrl] = useState<string>("");
  const [contentType, setContentType] = useState<ContentTypeOption>("auto");
  const [detectedType, setDetectedType] = useState<"text/html" | "text/markdown" | "text/plain" | null>(null);
  const [ingestPercent, setIngestPercent] = useState<number>(0);
  const [ingestStatus, setIngestStatus] = useState<string | null>(null);
  const [testSummary, setTestSummary] = useState<SummaryResult | null>(null);
  const [isSummarizing, setIsSummarizing] = useState(false);
  const [summaryProgress, setSummaryProgress] = useState<SummarizationProgress | null>(null);
  const [showPreview, setShowPreview] = useState(true);
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);

  // File input ref
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Compute the effective content type (detected or manually selected)
  const effectiveContentType = useMemo(() => {
    if (contentType === "auto") {
      return detectedType || "text/plain";
    }
    return contentType;
  }, [contentType, detectedType]);

  // Compute the preview HTML
  const previewHtml = useMemo(() => {
    if (!content.trim()) return "";
    try {
      return convertToHtml(content, effectiveContentType);
    } catch {
      return "";
    }
  }, [content, effectiveContentType]);

  // Add message listener for browser extension
  useEffect(() => {
    console.log("Setting up message listener in SubmitScreen");
    // Handshake: notify extension/content script that page is ready
    window.postMessage({ type: "READY_FOR_EXTENSION" }, "*");
    const handleMessage = (event: MessageEvent) => {
      if (!event.origin || event.origin === "null") return;
      if (event.data && event.data.type === "FROM_EXTENSION") {
        alert(event.data.message);
      }
    };

    window.addEventListener("message", handleMessage);

    return () => window.removeEventListener("message", handleMessage);
  }, []);
  const navigate = useNavigate();
  const router = useRouter();
  console.log("Current route:", router.basepath);
  const { client } = useRemoteStorage();
  // const router = useRouter();
  // console.log("Current route:", router.location.pathname);
  // const navigate = useNavigate();

  const handleBack = () => {
    navigate({ to: "/" });
  };

  // Note: HTML content from browser extension is now handled by the content script
  // The content script will directly populate the textarea when the extension sends data

  const saveHtml = useCallback(
    async (afterExternalSave: AfterExternalSaveAction = AFTER_EXTERNAL_SAVE_ACTIONS.SHOW_LIST) => {
      // TODO: pass in headers/cookies for downloading

      // Wait until content is not empty
      if (!content.trim()) {
        return;
      }

      setIngestStatus(t("submit.ingesting"));
      try {
        // Determine the actual content type
        const actualContentType: "text/html" | "text/markdown" | "text/plain" =
          contentType === "auto" ? detectContentType(content) : contentType;

        // Convert content to HTML if needed
        const htmlContent = convertToHtml(content, actualContentType);

        const result = await ingestHtml(
          client,
          // corsProxy,
          htmlContent,
          "text/html", // Always save as HTML since we convert
          editUrl.trim() || null,
          (percent: number | null, message: string | null) => {
            if (percent !== null) {
              setIngestStatus(message);
              setIngestPercent(percent);
            }
          },
          { title: editTitle, author: editAuthor },
        );

        const article: Article = result.article;
        console.log("About to save article to IndexedDB:", article);
        await db.articles.put(article);
        trackCapture("paste");
        console.log("Article saved to IndexedDB successfully");

        // Verify the article was actually saved
        const savedArticle = await db.articles.get(article.slug);
        console.log("Retrieved saved article from IndexedDB:", savedArticle);

        // Force a database refresh by triggering a re-query
        await db.articles.toArray();

        // enqueueSnackbar(`Article saved successfully! Slug: ${article.slug}`, {
        //   variant: "success",
        // });

        // wait a bit before closing the dialog
        setTimeout(() => {
          setDialogVisible(false);
          setIngestStatus(null);
          setIngestPercent(0);
          setContent("");
          setEditTitle("");
          setEditAuthor("");
          setEditUrl("");
          setDetectedType(null);

          console.log("afterExternalSave", afterExternalSave);

          // Handle different after-save actions based on preference
          if (afterExternalSave === AFTER_EXTERNAL_SAVE_ACTIONS.CLOSE_TAB) {
            // Close the tab (used by bookmarklet)
            window.close();
          } else if (afterExternalSave === AFTER_EXTERNAL_SAVE_ACTIONS.SHOW_ARTICLE) {
            // Navigate to the article page
            navigate({ to: `/article/${article.slug}` });
          } else if (afterExternalSave === AFTER_EXTERNAL_SAVE_ACTIONS.SHOW_LIST) {
            // Navigate to the article list page
            navigate({ to: "/" });
          }
        }, 1500);
      } catch (error) {
        console.error(error);
        recordLog("error", "ingest", "Failed to save pasted content", {
          error: errorMessage(error),
        });
        enqueueSnackbar(t("submit.errorRequestingArticle"), { variant: "error" });
        setIngestStatus(null);
        setIngestPercent(0);
      }
    },
    [
      client,
      content,
      contentType,
      editTitle,
      editAuthor,
      editUrl,
      setDialogVisible,
      setIngestStatus,
      setIngestPercent,
      setContent,
      setDetectedType,
      enqueueSnackbar,
      navigate,
      t,
    ],
  );

  // Handle file upload
  const handleFileUpload = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (!file) return;

      const fileName = file.name.toLowerCase();
      const isPdf = fileName.endsWith(".pdf");
      const isImage = /\.(jpg|jpeg|png|gif|webp)$/.test(fileName);

      if (isPdf) {
        // Handle PDF files directly - ingest them without showing in textarea
        setIngestStatus(t("submit.ingestingPdf"));
        setUploadedFileName(file.name);
        try {
          const article = await ingestPdf(
            client,
            file,
            `file://${file.name}`,
            (percent: number | null, message: string | null) => {
              if (percent !== null) {
                setIngestStatus(message);
                setIngestPercent(percent);
              }
            }
          );

          await db.articles.put(article);
          trackCapture("file");

          setTimeout(() => {
            setIngestStatus(null);
            setIngestPercent(0);
            setUploadedFileName(null);
            navigate({ to: "/" });
          }, 1500);
        } catch (error) {
          console.error("Error ingesting PDF:", error);
          recordLog("error", "ingest", "Failed to ingest PDF file", {
            fileName: file.name,
            error: errorMessage(error),
          });
          enqueueSnackbar(t("submit.errorUploadingPdf"), { variant: "error" });
          setIngestStatus(null);
          setIngestPercent(0);
          setUploadedFileName(null);
        }
      } else if (isImage) {
        // Handle image files directly - ingest them without showing in textarea (like PDFs)
        setIngestStatus(t("submit.ingestingImage"));
        setUploadedFileName(file.name);

        // Determine MIME type from extension
        const ext = fileName.split(".").pop() || "";
        const mimeTypeMap: Record<string, string> = {
          jpg: "image/jpeg",
          jpeg: "image/jpeg",
          png: "image/png",
          gif: "image/gif",
          webp: "image/webp",
        };
        const mimeType = mimeTypeMap[ext] || "image/jpeg";

        try {
          const article = await ingestImage(
            client,
            file,
            mimeType,
            `file://${file.name}`,
            (percent: number | null, message: string | null) => {
              if (percent !== null) {
                setIngestStatus(message);
                setIngestPercent(percent);
              }
            }
          );

          await db.articles.put(article);
          trackCapture("file");

          setTimeout(() => {
            setIngestStatus(null);
            setIngestPercent(0);
            setUploadedFileName(null);
            navigate({ to: "/" });
          }, 1500);
        } catch (error) {
          console.error("Error ingesting image:", error);
          recordLog("error", "ingest", "Failed to ingest image file", {
            fileName: file.name,
            error: errorMessage(error),
          });
          enqueueSnackbar(t("submit.errorUploadingImage"), { variant: "error" });
          setIngestStatus(null);
          setIngestPercent(0);
          setUploadedFileName(null);
        }
      } else {
        // Handle text files (HTML, MD, TXT) - read and show in textarea
        const reader = new FileReader();
        reader.onload = (e) => {
          const text = e.target?.result as string;
          setContent(text);
          setUploadedFileName(file.name);

          // Auto-detect content type based on file extension
          if (fileName.endsWith(".html") || fileName.endsWith(".htm")) {
            setContentType("text/html");
            setDetectedType("text/html");
          } else if (fileName.endsWith(".md") || fileName.endsWith(".markdown")) {
            setContentType("text/markdown");
            setDetectedType("text/markdown");
          } else if (fileName.endsWith(".txt")) {
            setContentType("text/plain");
            setDetectedType("text/plain");
          } else {
            // Fallback to auto-detect from content
            setContentType("auto");
            setDetectedType(detectContentType(text));
          }
        };
        reader.onerror = () => {
          enqueueSnackbar(t("submit.errorReadingFile"), { variant: "error" });
        };
        reader.readAsText(file);
      }

      // Reset file input so the same file can be uploaded again
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    },
    [client, enqueueSnackbar, navigate, t]
  );

  const handleTestSummary = async () => {
    if (!content.trim()) {
      enqueueSnackbar(t("submit.enterContentFirst"), { variant: "warning" });
      return;
    }

    // Get summarization config from cookies
    const provider = getSummaryProviderFromCookie();
    const model = getEffectiveSummaryModel(provider);
    const apiKey = getApiKeyForProvider(provider) || "";
    const baseUrl = getSummaryCustomBaseUrlFromCookie();
    const providerConfig = getProviderConfig(provider);

    if (providerConfig?.requiresApiKey && !apiKey) {
      enqueueSnackbar(t("submit.apiKeyRequired"), { variant: "warning" });
      return;
    }

    if (providerConfig?.isCustom && !baseUrl.trim()) {
      enqueueSnackbar(t("submit.serverUrlRequired"), { variant: "warning" });
      return;
    }

    setIsSummarizing(true);
    setTestSummary(null);

    try {
      // Determine the actual content type and convert if needed
      const actualContentType: "text/html" | "text/markdown" | "text/plain" =
        contentType === "auto" ? detectContentType(content) : contentType;
      const htmlContent = convertToHtml(content, actualContentType);

      // Extract text from HTML for summarization
      const parser = new DOMParser();
      const doc = parser.parseFromString(htmlContent, "text/html");
      const plainText = doc.body.textContent || "";

      if (plainText.length < 100) {
        enqueueSnackbar(t("submit.contentTooShort"), { variant: "warning" });
        setIsSummarizing(false);
        setSummaryProgress(null);
        return;
      }

      const result = await summarizeText(
        plainText,
        buildSummarySettings(),
        provider,
        apiKey,
        model,
        (progress) => {
          setSummaryProgress(progress);
        },
        baseUrl,
      );

      setTestSummary(result);
      setSummaryProgress(null);
    } catch (error) {
      console.error("Failed to generate test summary:", error);
      const detail = error instanceof Error ? error.message : t("submit.unknownError");
      enqueueSnackbar(t("submit.summaryFailed", { error: detail }), { variant: "error" });
    } finally {
      setIsSummarizing(false);
    }
  };

  const contentTypeName = (value: string): string => {
    switch (value) {
      case "auto":
        return t("submit.contentTypeOptions.auto");
      case "text/html":
        return t("submit.contentTypeOptions.html");
      case "text/markdown":
        return t("submit.contentTypeOptions.markdown");
      case "text/plain":
        return t("submit.contentTypeOptions.plainText");
      default:
        return value;
    }
  };

  return (
    <Box sx={{ flexGrow: 1, backgroundColor: "background.default" }}>
      {/* Header */}
      <AppBar
        sx={{
          // display: "flex",
          position: "sticky",
          top: 0,
          zIndex: 1000,
          // backgroundColor: "background.paper",
        }}
      >
        <Toolbar>
          <IconButton edge="start" color="inherit" onClick={handleBack} sx={{ mr: 2 }}>
            <ArrowBackIcon />
          </IconButton>
          <Typography variant="h6" component="div" sx={{ flexGrow: 1 }}>
            {t("submit.pageTitle")}
          </Typography>
        </Toolbar>
      </AppBar>

      {/* Hidden file input */}
      <input
        type="file"
        ref={fileInputRef}
        style={{ display: "none" }}
        accept=".html,.htm,.md,.markdown,.txt,.pdf,.jpg,.jpeg,.png,.gif,.webp"
        onChange={handleFileUpload}
      />

      {/* Content */}
      <Container maxWidth="md" sx={{ mt: 2 }}>
        <ProxyHealthBanner />
        <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 1 }}>
          <Typography variant="body1">
            {t("submit.pasteHint")}
          </Typography>
          <Tooltip
            title={
              <Box sx={{ p: 0.5 }}>
                <Typography variant="body2" sx={{ fontWeight: 600, mb: 0.5 }}>{t("submit.supportedFormats")}</Typography>
                <Typography variant="body2">{t("submit.formatHtml")}</Typography>
                <Typography variant="body2">{t("submit.formatMarkdown")}</Typography>
                <Typography variant="body2">{t("submit.formatPlainText")}</Typography>
                <Typography variant="body2">{t("submit.formatPdf")}</Typography>
                <Typography variant="body2">{t("submit.formatImages")}</Typography>
              </Box>
            }
            arrow
            placement="bottom-end"
          >
            <Button
              variant="outlined"
              startIcon={<UploadFileIcon />}
              onClick={() => fileInputRef.current?.click()}
              disabled={ingestStatus !== null}
              size="small"
            >
              {t("submit.uploadFile")}
            </Button>
          </Tooltip>
        </Box>

        {/* Show uploaded file name */}
        {uploadedFileName && !ingestStatus && (
          <Chip
            label={t("submit.fileChip", { name: uploadedFileName })}
            onDelete={() => {
              setUploadedFileName(null);
              setContent("");
              setDetectedType(null);
            }}
            size="small"
            sx={{ mb: 1 }}
          />
        )}

        {/* Binary file upload progress (PDF, images) */}
        {ingestStatus && uploadedFileName && (
          <Box sx={{ mb: 2 }}>
            <Typography variant="body2" color="text.secondary" gutterBottom>
              {t("submit.uploadStatusLine", { status: ingestStatus, file: uploadedFileName })}
            </Typography>
            <LinearProgress variant="determinate" value={ingestPercent} />
          </Box>
        )}

        {/* Optional metadata overrides. Left blank, these fall back to values
            Readability derives from the content. */}
        <Stack spacing={2} sx={{ mb: 2 }}>
          <TextField
            label={t("submit.titleLabel")}
            value={editTitle}
            onChange={(e) => setEditTitle(e.target.value)}
            fullWidth
            variant="outlined"
            size="small"
            disabled={ingestStatus !== null}
            helperText={t("submit.optionalFromContent")}
          />
          <TextField
            label={t("submit.authorLabel")}
            value={editAuthor}
            onChange={(e) => setEditAuthor(e.target.value)}
            fullWidth
            variant="outlined"
            size="small"
            disabled={ingestStatus !== null}
            helperText={t("submit.optionalFromContent")}
          />
          <TextField
            label={t("submit.url")}
            value={editUrl}
            onChange={(e) => setEditUrl(e.target.value)}
            fullWidth
            variant="outlined"
            size="small"
            disabled={ingestStatus !== null}
            helperText={t("submit.optionalSourceLink")}
          />
        </Stack>

        {/* Content Type Selector */}
        <Box sx={{ display: "flex", gap: 2, alignItems: "center", mb: 2, flexWrap: "wrap" }}>
          <FormControl size="small" sx={{ minWidth: 180 }}>
            <InputLabel id="content-type-label">{t("submit.contentTypeLabel")}</InputLabel>
            <Select
              labelId="content-type-label"
              id="content-type-select"
              value={contentType}
              label={t("submit.contentTypeLabel")}
              onChange={(e) => setContentType(e.target.value as ContentTypeOption)}
              disabled={ingestStatus !== null}
            >
              {CONTENT_TYPE_OPTIONS.map((option) => (
                <MenuItem key={option.value} value={option.value}>
                  {contentTypeName(option.value)}
                </MenuItem>
              ))}
            </Select>
          </FormControl>

          {/* Show detected/effective type with a prominent chip */}
          {content.trim() && (
            <Chip
              label={t("submit.willSaveAs", { type: contentTypeName(effectiveContentType) })}
              color={
                effectiveContentType === "text/html" ? "primary" :
                effectiveContentType === "text/markdown" ? "secondary" :
                "default"
              }
              variant="outlined"
              size="small"
            />
          )}

          {/* Auto-detect indicator */}
          {contentType === "auto" && detectedType && (
            <Typography variant="body2" color="text.secondary">
              {t("submit.autoDetected")}
            </Typography>
          )}
        </Box>

        <TextField
          multiline
          minRows={10}
          label={t("submit.contentLabel")}
          value={content}
          onChange={(e) => {
            const newContent = e.target.value;
            setContent(newContent);
            // Auto-detect content type as user types
            if (newContent.trim()) {
              setDetectedType(detectContentType(newContent));
            } else {
              setDetectedType(null);
            }
          }}
          fullWidth
          margin="normal"
          autoFocus
          disabled={ingestStatus !== null}
          placeholder={t("submit.contentPlaceholder")}
        />
        <Box sx={{ display: "flex", gap: 2, mt: 2, flexWrap: "wrap" }}>
          <Button
            onClick={() => saveHtml()}
            variant="contained"
            disabled={ingestStatus !== null || !content.trim()}
          >
            {t("submit.save")}
          </Button>
          <Button
            onClick={handleTestSummary}
            variant="outlined"
            disabled={isSummarizing || !content.trim()}
          >
            {isSummarizing ? t("submit.summarizing") : t("submit.testSummary")}
          </Button>
          <Button
            onClick={() => setShowPreview(!showPreview)}
            variant="text"
            startIcon={<PreviewIcon />}
            endIcon={showPreview ? <ExpandLessIcon /> : <ExpandMoreIcon />}
            disabled={!content.trim()}
          >
            {showPreview ? t("submit.hidePreview") : t("submit.showPreview")}
          </Button>
        </Box>

        {/* Live Preview Panel */}
        <Collapse in={showPreview && !!content.trim()}>
          <Paper
            sx={{
              mt: 2,
              p: 2,
              bgcolor: "background.paper",
              border: "1px solid",
              borderColor: "divider",
              maxHeight: "400px",
              overflow: "auto",
            }}
          >
            <Typography variant="subtitle2" color="text.secondary" gutterBottom sx={{ display: "flex", alignItems: "center", gap: 1 }}>
              <PreviewIcon fontSize="small" />
              {t("submit.livePreview")}
              {effectiveContentType && (
                <Chip
                  label={contentTypeName(effectiveContentType)}
                  size="small"
                  variant="outlined"
                  sx={{ ml: 1 }}
                />
              )}
            </Typography>
            <Box
              sx={{
                mt: 1,
                lineHeight: 1.7,
                "& p": { margin: "0.5em 0" },
                "& ul, & ol": { pl: 2, my: 1 },
                "& li": { mb: 0.5 },
                "& strong": { fontWeight: 600 },
                "& h1": { fontSize: "1.5em", fontWeight: 600, mt: 1, mb: 0.5 },
                "& h2": { fontSize: "1.3em", fontWeight: 600, mt: 1, mb: 0.5 },
                "& h3": { fontSize: "1.15em", fontWeight: 600, mt: 1, mb: 0.5 },
                "& h4, & h5, & h6": { fontWeight: 600, mt: 1, mb: 0.5 },
                "& pre": {
                  bgcolor: "grey.100",
                  p: 1,
                  borderRadius: 1,
                  overflow: "auto",
                  fontFamily: "monospace",
                  fontSize: "0.9em",
                },
                "& code": {
                  bgcolor: "grey.100",
                  px: 0.5,
                  borderRadius: 0.5,
                  fontFamily: "monospace",
                  fontSize: "0.9em",
                },
                "& blockquote": {
                  borderLeft: "3px solid",
                  borderColor: "grey.400",
                  pl: 2,
                  ml: 0,
                  color: "text.secondary",
                },
                "& table": {
                  borderCollapse: "collapse",
                  width: "100%",
                  my: 1,
                },
                "& th, & td": {
                  border: "1px solid",
                  borderColor: "divider",
                  p: 1,
                },
                "& th": {
                  bgcolor: "grey.100",
                  fontWeight: 600,
                },
                "& a": {
                  color: "primary.main",
                },
                "& img": {
                  maxWidth: "100%",
                  height: "auto",
                },
                "& hr": {
                  border: "none",
                  borderTop: "1px solid",
                  borderColor: "divider",
                  my: 2,
                },
              }}
              dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(previewHtml) }}
            />
          </Paper>
        </Collapse>

        {/* Summary Progress */}
        {isSummarizing && (
          <Box sx={{ mt: 2 }}>
            <Typography variant="body2" color="text.secondary" gutterBottom>
              {summaryProgress?.status === "summarizing" && summaryProgress.totalPasses > 1
                ? t("common.summaryStep", { pass: summaryProgress.pass, total: summaryProgress.totalPasses })
                : t("submit.generatingSummary")}
            </Typography>
            <LinearProgress />
          </Box>
        )}
        {/* Test Summary Result */}
        {testSummary && (
          <Paper sx={{ mt: 2, p: 2, bgcolor: "background.paper" }}>
            <Typography variant="subtitle2" color="text.secondary" gutterBottom>
              {t("submit.generatedSummary")}
            </Typography>
            <Box
              sx={{
                lineHeight: 1.7,
                "& p": { margin: "0.5em 0" },
                "& ul, & ol": { pl: 2, my: 1 },
                "& li": { mb: 0.5 },
                "& strong": { fontWeight: 600 },
                "& h1, & h2, & h3, & h4": { mt: 1.5, mb: 0.5, fontWeight: 600 },
              }}
            >
              <SummaryWarnings coverage={testSummary.coverage} cutOff={testSummary.cutOff} />
              <ReactMarkdown>{testSummary.summary}</ReactMarkdown>
            </Box>
          </Paper>
        )}
      </Container>

      {/* Add Article Dialog */}
      <Dialog open={dialogVisible} onClose={() => setDialogVisible(false)} maxWidth="sm" fullWidth>
        <DialogTitle>{t("submit.addArticle")}</DialogTitle>
        <DialogContent>
          {ingestPercent > 0 && (
            <Box sx={{ mt: 2 }}>
              <Typography variant="body2" color="text.secondary" gutterBottom>
                {ingestStatus}
              </Typography>
              <LinearProgress variant="determinate" value={ingestPercent} />
            </Box>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDialogVisible(false)}>{t("submit.cancel")}</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
