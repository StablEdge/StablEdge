/**
 * 主题包审阅内容：基本信息、预览图、错误 / 提示、被忽略的内容、对比度（未通过标红）、自带字体。
 * 纯展示，状态与按钮在 `ThemeImportDialog`。
 */
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ContrastResult, ThemeInspectReport, ThemeIssue } from "../../../generated/commands";
import { formatBytes } from "../../../shared/format/bytes";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { AlertTriangle } from "../../../shared/ui/icons";
import { inlineImageUrl, pickLocalizedText } from "../themeText";

const SECTION_TITLE_CLASS = "text-caption font-medium text-fg-secondary";
const LIST_CLASS = "mt-1 space-y-0.5 text-caption text-fg-muted";

function IssueList({
  title,
  issues,
  tone,
}: {
  title: string;
  issues: ThemeIssue[];
  tone: "danger" | "warning";
}) {
  if (issues.length === 0) return null;
  return (
    <InlineAlert tone={tone} icon={<AlertTriangle size={14} />}>
      <p className="font-medium">{title}</p>
      <ul className="mt-1 space-y-0.5">
        {issues.map((issue, index) => (
          <li key={`${issue.code}-${index}`} className="break-words">
            {issue.message}
            {issue.path ? <span className="text-fg-subtle"> · {issue.path}</span> : null}
          </li>
        ))}
      </ul>
    </InlineAlert>
  );
}

function ContrastSection({ results }: { results: ContrastResult[] }) {
  const { t } = useTranslation("settings");
  if (results.length === 0) return null;
  const failed = results.filter((result) => !result.passed);
  return (
    <div>
      <p className={SECTION_TITLE_CLASS}>{t("theme.import.contrast.title")}</p>
      {failed.length === 0 ? (
        <p className="mt-1 text-caption text-success">
          {t("theme.import.contrast.allPassed", { count: results.length })}
        </p>
      ) : (
        <>
          <p className="mt-1 text-caption text-danger">
            {t("theme.import.contrast.failed", { count: failed.length })}
          </p>
          <ul className={LIST_CLASS}>
            {failed.map((result, index) => (
              <li key={`${result.mode}-${result.foreground}-${index}`} className="text-danger">
                {t("theme.import.contrast.item", {
                  mode: result.mode,
                  foreground: result.foreground,
                  background: result.background,
                  ratio:
                    result.ratio === null
                      ? t("theme.import.contrast.unknown")
                      : result.ratio.toFixed(2),
                  minimum: result.minimum,
                })}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export function ThemeInspectSummary({ report }: { report: ThemeInspectReport }) {
  const { t, i18n } = useTranslation("settings");
  const previewUrl = useMemo(() => inlineImageUrl(report.preview), [report.preview]);
  useEffect(
    () => () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    },
    [previewUrl],
  );
  const [showDropped, setShowDropped] = useState(false);

  const name = pickLocalizedText(report.name, i18n.language, t("theme.unnamed"));
  const description = pickLocalizedText(report.description, i18n.language);
  const { droppedTokens, droppedFiles, warnings, fonts, contrast } = report.report;
  const droppedCount = droppedTokens.length + droppedFiles.length;
  const meta = [
    report.author ? t("theme.meta.author", { author: report.author }) : null,
    report.version ? t("theme.meta.version", { version: report.version }) : null,
    report.base ? t(`theme.base.${report.base}`, { defaultValue: report.base }) : null,
    formatBytes(report.packageBytes),
  ].filter(Boolean);

  return (
    <div className="space-y-3">
      <div className="flex gap-3">
        {previewUrl ? (
          <img
            src={previewUrl}
            alt=""
            className="h-20 w-32 shrink-0 rounded-chat-control object-cover"
          />
        ) : null}
        <div className="min-w-0 flex-1">
          <p className="truncate text-body font-medium text-fg">{name}</p>
          {description ? (
            <p className="mt-0.5 line-clamp-2 text-caption text-fg-muted">{description}</p>
          ) : null}
          <p className="mt-1 text-caption text-fg-subtle">{meta.join(" · ")}</p>
        </div>
      </div>

      <IssueList title={t("theme.import.errors")} issues={report.errors} tone="danger" />
      <IssueList title={t("theme.import.warnings")} issues={warnings} tone="warning" />
      <ContrastSection results={contrast} />

      {fonts.length > 0 ? (
        <p className="text-caption text-fg-muted">
          {t("theme.import.fonts", {
            list: fonts
              .map((font) => `${font.family ?? font.slot} (${formatBytes(font.bytes)})`)
              .join(", "),
          })}
        </p>
      ) : null}

      {droppedCount > 0 ? (
        <div>
          <button
            type="button"
            className="text-caption text-fg-muted underline-offset-2 hover:underline"
            onClick={() => setShowDropped((value) => !value)}
            aria-expanded={showDropped}
          >
            {t("theme.import.dropped", { count: droppedCount })}
          </button>
          {showDropped ? (
            <ul className={LIST_CLASS}>
              {droppedTokens.map((token, index) => (
                <li key={`token-${token.scope}-${token.name}-${index}`} className="break-all">
                  {t("theme.import.droppedToken", {
                    scope: token.scope,
                    name: token.name,
                    reason: token.reason,
                  })}
                </li>
              ))}
              {droppedFiles.map((file) => (
                <li key={`file-${file}`} className="break-all">
                  {file}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
