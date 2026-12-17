/**
 * Agent 改了文件、而用户还有未保存改动时，工具栏下方的横幅（设计 11.3）。
 * 纯展示：状态和动作都由编辑器传入；合并 = 在新文件上重开会话、重放操作日志，冲突格默认以用户的为准。
 * 保存时宿主返回 OFFICE_XLSX_BASE_CHANGED 也走这条横幅。
 */
import { AlertTriangle, CheckCircle2, Loader2, X } from "../../../shared/ui/icons";
import { useState } from "react";
import { useTranslation } from "react-i18next";

/** 冲突列表最多列这么多条，其余只给数字。 */
export const XLSX_CONFLICT_LIST_LIMIT = 50;

export type XlsxConflictCell = {
  sheetId: string;
  sheetName: string;
  /** A1 地址。 */
  cell: string;
  mine: string;
  theirs: string;
};

/**
 * changed：Agent 改了磁盘、用户有未保存改动（agentCells = Agent 改到的格数，只算前端缓存过的块，不知道时 null；
 *   conflicts = 两边都改了的格）。merged：已合并，冲突格按用户的填。
 */
export type XlsxChangeBannerState =
  | { kind: "changed"; pending: number; agentCells: number | null; conflicts: XlsxConflictCell[] }
  | { kind: "merging" }
  | { kind: "merged"; conflicts: XlsxConflictCell[] }
  | { kind: "failed"; detail: string };

export type XlsxChangeBannerProps = {
  state: XlsxChangeBannerState | null;
  onMerge: () => void;
  onDiscard: () => void;
  onDismiss: () => void;
  onGotoCell: (conflict: XlsxConflictCell) => void;
};

const BUTTON =
  "flex h-6 shrink-0 items-center rounded-md border border-line bg-surface px-2 text-caption text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg";
const PRIMARY =
  "flex h-6 shrink-0 items-center rounded-md bg-brand-600 px-2 text-caption font-medium text-white transition-colors hover:bg-brand-700";

function ConflictList({
  conflicts,
  onGotoCell,
}: {
  conflicts: XlsxConflictCell[];
  onGotoCell: (c: XlsxConflictCell) => void;
}) {
  const { t } = useTranslation("editor");
  const shown = conflicts.slice(0, XLSX_CONFLICT_LIST_LIMIT);
  const show = (value: string) =>
    value === "" ? t("office.xlsxEdit.banner.conflictEmpty") : value;
  return (
    <ul className="max-h-40 overflow-y-auto border-t border-line px-3 py-1 text-caption">
      {shown.map((conflict) => {
        const where = `${conflict.sheetName}!${conflict.cell}`;
        return (
          <li
            key={`${conflict.sheetId}!${conflict.cell}`}
            className="flex min-w-0 items-center gap-3 py-0.5"
          >
            <button
              type="button"
              onClick={() => onGotoCell(conflict)}
              title={t("office.xlsxEdit.banner.conflictGoto", { cell: where })}
              className="w-28 shrink-0 truncate text-left font-mono text-brand-600 hover:underline"
            >
              {where}
            </button>
            <span className="min-w-0 flex-1 truncate text-fg">
              {t("office.xlsxEdit.banner.conflictMine", { value: show(conflict.mine) })}
            </span>
            <span className="min-w-0 flex-1 truncate text-fg-muted">
              {t("office.xlsxEdit.banner.conflictTheirs", { value: show(conflict.theirs) })}
            </span>
          </li>
        );
      })}
      {conflicts.length > shown.length ? (
        <li className="py-0.5 text-fg-muted">
          {t("office.xlsxEdit.banner.conflictMore", { count: conflicts.length - shown.length })}
        </li>
      ) : null}
    </ul>
  );
}

export function XlsxChangeBanner({
  state,
  onMerge,
  onDiscard,
  onDismiss,
  onGotoCell,
}: XlsxChangeBannerProps) {
  const { t } = useTranslation("editor");
  const [expanded, setExpanded] = useState(false);
  if (!state) return null;

  const conflicts = state.kind === "merged" || state.kind === "changed" ? state.conflicts : [];
  const warn = state.kind === "changed" || state.kind === "failed" || conflicts.length > 0;
  const tone = warn
    ? "bg-warning/10 text-warning"
    : state.kind === "merging"
      ? "bg-surface-elevated text-fg-secondary"
      : "bg-success-soft text-success";
  const Icon = state.kind === "merging" ? Loader2 : warn ? AlertTriangle : CheckCircle2;

  let message: string;
  if (state.kind === "changed" && state.agentCells !== null)
    message = t("office.xlsxEdit.banner.changedCells", {
      cells: state.agentCells,
      count: state.pending,
    });
  else if (state.kind === "changed")
    message = t("office.xlsxEdit.banner.changed", { count: state.pending });
  else if (state.kind === "merging") message = t("office.xlsxEdit.banner.merging");
  else if (state.kind === "failed")
    message = t("office.xlsxEdit.banner.failed", { detail: state.detail });
  else if (conflicts.length > 0)
    message = t("office.xlsxEdit.banner.mergedConflicts", { count: conflicts.length });
  else message = t("office.xlsxEdit.banner.mergedClean");

  return (
    <div className="shrink-0 border-b border-line" data-testid="xlsx-change-banner">
      <div
        role={state.kind === "failed" ? "alert" : "status"}
        className={`flex items-center gap-2 px-3 py-1.5 text-caption ${tone}`}
      >
        <Icon size={14} className={`shrink-0 ${state.kind === "merging" ? "animate-spin" : ""}`} />
        <span className="min-w-0 flex-1 truncate" title={message}>
          {message}
        </span>
        {conflicts.length > 0 ? (
          <button
            type="button"
            className={BUTTON}
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            {t(
              expanded
                ? "office.xlsxEdit.banner.hideConflicts"
                : "office.xlsxEdit.banner.viewConflicts",
              { count: conflicts.length },
            )}
          </button>
        ) : null}
        {state.kind === "changed" || state.kind === "failed" ? (
          <>
            <button type="button" className={BUTTON} onClick={onDiscard}>
              {t("office.xlsxEdit.banner.discard")}
            </button>
            <button type="button" className={PRIMARY} onClick={onMerge}>
              {t(
                state.kind === "failed"
                  ? "office.xlsxEdit.banner.retry"
                  : "office.xlsxEdit.banner.merge",
              )}
            </button>
          </>
        ) : null}
        {state.kind === "merged" ? (
          <button
            type="button"
            aria-label={t("office.xlsxEdit.banner.dismiss")}
            title={t("office.xlsxEdit.banner.dismiss")}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg"
            onClick={onDismiss}
          >
            <X size={14} />
          </button>
        ) : null}
      </div>
      {expanded && conflicts.length > 0 ? (
        <ConflictList conflicts={conflicts} onGotoCell={onGotoCell} />
      ) : null}
    </div>
  );
}
