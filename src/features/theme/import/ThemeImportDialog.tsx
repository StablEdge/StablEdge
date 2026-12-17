/**
 * 主题包导入审阅框：先 inspect 给出审阅内容，用户确认后导入（可取消，显示进度），
 * 可选「导入并应用」。已导入过同一作者主题时让用户选「更新原有的」还是「另存一份」。
 *
 * 对比度未通过不拦导入，只标红；应用后的 15 秒试用条同样标红提示。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type {
  ThemeImportProgress,
  ThemeInspectReport,
  ThemeSummary,
} from "../../../generated/commands";
import { EVENT } from "../../../platform/events";
import { listenHostEvent } from "../../../platform/listen";
import { logger } from "../../../platform/log";
import { formatBytes } from "../../../shared/format/bytes";
import { ModalShell } from "../../../shared/ui/ModalShell";
import { Loader2 } from "../../../shared/ui/icons";
import {
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_PRIMARY_CLASS,
  CHAT_BUTTON_SOFT_CLASS,
} from "../../chat/surface/chatSurfaceStyles";
import { applyTheme, refreshThemeLibrary, themeErrorMessage } from "../actions/themeActions";
import { themeApi } from "../api/themeApi";
import { pickLocalizedText } from "../themeText";
import { ThemeInspectSummary } from "./ThemeInspectSummary";

type Phase =
  | { kind: "inspecting" }
  | { kind: "review"; report: ThemeInspectReport }
  | { kind: "importing"; report: ThemeInspectReport; requestId: string; apply: boolean }
  | { kind: "failed"; message: string };

const COPY_CHOICE = "";

function newRequestId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `theme-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function ImportProgressBar({ progress }: { progress: ThemeImportProgress | null }) {
  const { t } = useTranslation("settings");
  const total = progress?.totalBytes ?? 0;
  const percent =
    total > 0 ? Math.min(100, Math.round(((progress?.doneBytes ?? 0) / total) * 100)) : 0;
  return (
    <div className="space-y-1.5" role="status" aria-live="polite">
      <div className="flex items-center gap-2 text-caption text-fg-muted">
        <Loader2 size={14} className="animate-spin" />
        <span>{t(`theme.import.progress.${progress?.stage ?? "scan"}`)}</span>
        {total > 0 ? (
          <span className="ml-auto tabular-nums">
            {t("theme.import.progress.bytes", {
              done: formatBytes(progress?.doneBytes ?? 0),
              total: formatBytes(total),
            })}
          </span>
        ) : null}
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-chat-inset">
        <div className="h-full bg-brand transition-all" style={{ width: `${percent}%` }} />
      </div>
      {progress?.currentEntry ? (
        <p className="truncate text-caption text-fg-subtle">{progress.currentEntry}</p>
      ) : null}
    </div>
  );
}

export function ThemeImportDialog({ path, onDone }: { path: string; onDone: () => void }) {
  const { t, i18n } = useTranslation("settings");
  const [phase, setPhase] = useState<Phase>({ kind: "inspecting" });
  const [progress, setProgress] = useState<ThemeImportProgress | null>(null);
  const [replaceChoice, setReplaceChoice] = useState<string>(COPY_CHOICE);
  const [applyLayout, setApplyLayout] = useState(false);
  const requestIdRef = useRef<string | null>(null);
  const cancelledRef = useRef(false);

  useEffect(() => {
    let alive = true;
    setPhase({ kind: "inspecting" });
    themeApi
      .inspect(path)
      .then((report) => {
        if (!alive) return;
        setReplaceChoice(report.updateCandidates[0]?.themeId ?? COPY_CHOICE);
        setApplyLayout(report.hasLayout);
        setPhase({ kind: "review", report });
      })
      .catch((error) => {
        logger.warn("inspect theme package failed", error);
        if (alive) setPhase({ kind: "failed", message: themeErrorMessage(error) });
      });
    return () => {
      alive = false;
    };
  }, [path]);

  // 进度事件按 requestId 过滤：别的窗口 / 别的导入的进度不归这个框。
  useEffect(() => {
    const off = listenHostEvent(EVENT.HOST.UI_THEME_IMPORT_PROGRESS, (event) => {
      if (event.payload.requestId === requestIdRef.current) setProgress(event.payload);
    });
    return () => void off.then((unlisten) => unlisten());
  }, []);

  const startImport = useCallback(
    async (report: ThemeInspectReport, apply: boolean) => {
      const requestId = newRequestId();
      requestIdRef.current = requestId;
      cancelledRef.current = false;
      setProgress(null);
      setPhase({ kind: "importing", report, requestId, apply });
      let summary: ThemeSummary;
      try {
        summary = await themeApi.import(path, requestId, replaceChoice || null);
      } catch (error) {
        requestIdRef.current = null;
        if (cancelledRef.current) {
          setPhase({ kind: "review", report });
          return;
        }
        logger.warn("import theme package failed", error);
        setPhase({ kind: "failed", message: themeErrorMessage(error) });
        return;
      }
      requestIdRef.current = null;
      await refreshThemeLibrary();
      if (apply) {
        const lowContrast = report.report.contrast.some((result) => !result.passed);
        await applyTheme(summary.themeId, {
          name: pickLocalizedText(summary.name, i18n.language, t("theme.unnamed")),
          applyLayout: applyLayout && summary.hasLayout,
          lowContrast,
        });
      }
      onDone();
    },
    [applyLayout, i18n.language, onDone, path, replaceChoice, t],
  );

  const cancelImport = useCallback(() => {
    const requestId = requestIdRef.current;
    if (!requestId) return;
    cancelledRef.current = true;
    void themeApi.cancelImport(requestId).catch((error) => {
      logger.warn("cancel theme import failed", error);
    });
  }, []);

  const importing = phase.kind === "importing";
  const close = importing ? cancelImport : onDone;

  let body: ReactNode;
  let footer: ReactNode;
  if (phase.kind === "inspecting") {
    body = (
      <p className="flex items-center gap-2 text-body text-fg-muted">
        <Loader2 size={14} className="animate-spin" />
        {t("theme.import.inspecting")}
      </p>
    );
    footer = (
      <button type="button" className={CHAT_BUTTON_GHOST_CLASS} onClick={onDone}>
        {t("theme.import.cancel")}
      </button>
    );
  } else if (phase.kind === "failed") {
    body = (
      <>
        <p className="break-words text-body text-danger">
          {t("theme.import.failed", { message: phase.message })}
        </p>
        <p className="mt-2 break-all text-caption text-fg-muted">{path}</p>
      </>
    );
    footer = (
      <button type="button" className={CHAT_BUTTON_PRIMARY_CLASS} onClick={onDone}>
        {t("theme.import.close")}
      </button>
    );
  } else {
    const { report } = phase;
    const candidates = report.updateCandidates;
    body = (
      <div className="space-y-4">
        <ThemeInspectSummary report={report} />
        {report.ok && candidates.length > 0 ? (
          <fieldset className="space-y-1.5" disabled={importing}>
            <legend className="text-caption font-medium text-fg-secondary">
              {t("theme.import.update.title")}
            </legend>
            {candidates.map((candidate) => (
              <label
                key={candidate.themeId}
                className="flex items-center gap-2 text-caption text-fg"
              >
                <input
                  type="radio"
                  name="theme-import-target"
                  checked={replaceChoice === candidate.themeId}
                  onChange={() => setReplaceChoice(candidate.themeId)}
                />
                {t("theme.import.update.replace", {
                  version: candidate.version ?? t("theme.meta.noVersion"),
                })}
              </label>
            ))}
            <label className="flex items-center gap-2 text-caption text-fg">
              <input
                type="radio"
                name="theme-import-target"
                checked={replaceChoice === COPY_CHOICE}
                onChange={() => setReplaceChoice(COPY_CHOICE)}
              />
              {t("theme.import.update.copy")}
            </label>
          </fieldset>
        ) : null}
        {report.ok && report.hasLayout ? (
          <label className="flex items-start gap-2 text-caption text-fg">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={applyLayout}
              disabled={importing}
              onChange={(event) => setApplyLayout(event.target.checked)}
            />
            <span>
              {t("theme.import.layout")}
              <span className="block text-fg-muted">{t("theme.import.layoutHint")}</span>
            </span>
          </label>
        ) : null}
        {importing ? <ImportProgressBar progress={progress} /> : null}
      </div>
    );
    footer = importing ? (
      <button type="button" className={CHAT_BUTTON_SOFT_CLASS} onClick={cancelImport}>
        {t("theme.import.cancel")}
      </button>
    ) : (
      <>
        <button type="button" className={CHAT_BUTTON_GHOST_CLASS} onClick={onDone}>
          {t(report.ok ? "theme.import.cancel" : "theme.import.close")}
        </button>
        {report.ok ? (
          <>
            <button
              type="button"
              className={CHAT_BUTTON_SOFT_CLASS}
              onClick={() => void startImport(report, false)}
            >
              {t("theme.import.confirm")}
            </button>
            <button
              type="button"
              className={CHAT_BUTTON_PRIMARY_CLASS}
              onClick={() => void startImport(report, true)}
            >
              {t("theme.import.confirmApply")}
            </button>
          </>
        ) : null}
      </>
    );
  }

  return (
    <ModalShell
      title={t("theme.import.title")}
      onClose={close}
      dismissible={!importing}
      maxWidthClass="max-w-lg"
      footer={footer}
    >
      {body}
    </ModalShell>
  );
}
