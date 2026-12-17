import { lazy, memo, Suspense, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Check,
  ChevronDown,
  ChevronRight,
  GitCompareArrows,
  RotateCcw,
} from "../../../shared/ui/icons";
import type { EditChange, EditChangeDiff } from "../../../generated/commands";
import { invokeCmd } from "../../../platform/invoke";
import { CMD } from "../../../platform/commands";
import { FileIcon } from "../../../components/fileIcons/FileIcon";
import { OpenInEditorMenu } from "../../../components/Chat/chatCards/OpenInEditorMenu";
import { wantsDirectOpen } from "../../chat-peek/openFromChat";
import { openWith } from "../../open-with/openWith";
import { DIFF_BASE } from "../../editor/side-by-side-diff/constants";
import { openFileDiff } from "../../editor/side-by-side-diff/openFileDiff";
import { baseName } from "../../../components/Layout/projectFiles/fileActions";
import {
  CHAT_CHANGE_STAT_ADD_CLASS,
  CHAT_CHANGE_STAT_DEL_CLASS,
  CHAT_LINK_TEXT_CLASS,
} from "../surface/chatSurfaceStyles";

// 汇总栏常驻在对话视图里，Monaco 只在展开某个文件时才需要。
const MiniMonacoDiff = lazy(() =>
  import("../../../components/editor/MiniMonacoDiff").then((m) => ({ default: m.MiniMonacoDiff })),
);

export const ICON_BUTTON =
  "shrink-0 rounded-chat-control p-1 text-fg-muted transition-colors hover:bg-chat-inset hover:text-fg disabled:opacity-40 disabled:hover:bg-transparent";
const CHANGE_ROW_CLASS =
  "group flex items-center gap-1.5 rounded-chat-control px-1 py-0.5 text-caption hover:bg-chat-inset";

type DiffState = { status: "loading" } | { status: "ready"; diff: EditChangeDiff | null };

function parentDir(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut > 0 ? path.slice(0, cut) : "";
}

type LineCounts = { added: number; removed: number };

/** mono：等宽 micro（文件行）；caption：和停靠胶囊正文同字号，只把数字等宽。 */
export type LineStatsVariant = "mono" | "caption";

const LINE_STATS_CLASS: Record<LineStatsVariant, string> = {
  mono: "flex items-center gap-1 font-mono text-micro tabular-nums",
  caption: "flex items-center gap-1 text-caption tabular-nums",
};

export interface LineStatsProps {
  counts: LineCounts;
  variant?: LineStatsVariant;
}

/** 净增删（基线 → 当前）。 */
export function LineStats({ counts, variant = "mono" }: LineStatsProps) {
  const { added, removed } = counts;
  return (
    <span className={LINE_STATS_CLASS[variant]}>
      {added > 0 && <span className={CHAT_CHANGE_STAT_ADD_CLASS}>+{added}</span>}
      {removed > 0 && <span className={CHAT_CHANGE_STAT_DEL_CLASS}>-{removed}</span>}
    </span>
  );
}

function ChangeStats({ change }: { change: EditChange }) {
  const { t } = useTranslation("chat");
  if (change.binary) return <span className="text-fg-subtle">{t("changes.binary")}</span>;
  return <LineStats counts={change} />;
}

/** 基线与当前内容的完整对比；统计变了（又被写过）就重新拉。 */
function ChangeDiff({ threadId, change }: { threadId: string; change: EditChange }) {
  const { t } = useTranslation("chat");
  const [state, setState] = useState<DiffState>({ status: "loading" });
  useEffect(() => {
    let alive = true;
    setState({ status: "loading" });
    invokeCmd(CMD.EDIT_CHANGE_DIFF, { threadId, path: change.path })
      .then((diff) => alive && setState({ status: "ready", diff }))
      .catch(() => alive && setState({ status: "ready", diff: null }));
    return () => {
      alive = false;
    };
  }, [threadId, change.path, change.added, change.removed, change.kind]);

  const loading = (
    <p className="px-2 py-1 text-caption text-fg-subtle">{t("changes.loadingDiff")}</p>
  );
  if (state.status === "loading") return loading;
  if (!state.diff) {
    return <p className="px-2 py-1 text-caption text-fg-subtle">{t("changes.noDiff")}</p>;
  }
  return (
    <div className="max-h-72 overflow-y-auto">
      <Suspense fallback={loading}>
        <MiniMonacoDiff
          path={change.path}
          original={state.diff.original}
          modified={state.diff.modified}
          expanded
          firstLine={1}
        />
      </Suspense>
    </div>
  );
}

/**
 * 改动汇总里的一行。展开时可能有上千行：memo 后只在本行的改动或锁定状态变化时重渲染，
 * 回调按路径传参，父组件给所有行同一个稳定引用。
 */
export const EditChangeRow = memo(function EditChangeRow({
  threadId,
  change,
  disabled,
  onUndo,
  onKeep,
}: {
  threadId: string;
  change: EditChange;
  disabled: boolean;
  onUndo: (path: string) => void;
  onKeep: (path: string) => void;
}) {
  const { t } = useTranslation("chat");
  const [open, setOpen] = useState(false);
  const name = baseName(change.path);
  const canDiff = !change.binary;
  const exists = change.kind !== "deleted";
  const openChanged = (direct: boolean) => {
    if (!exists) return;
    void openWith({ path: change.path, source: "editChanges", direct }).catch(() => undefined);
  };

  return (
    <li data-testid="edit-change-row">
      <div className={CHANGE_ROW_CLASS}>
        <button
          type="button"
          disabled={!canDiff}
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          title={canDiff ? t(open ? "changes.hideDiff" : "changes.showDiff") : undefined}
          className="shrink-0 text-fg-subtle disabled:opacity-30"
        >
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </button>
        <FileIcon fileName={name} size={14} />
        <button
          type="button"
          onClick={(e) => openChanged(wantsDirectOpen(e))}
          title={change.path}
          className={`min-w-0 shrink truncate font-mono text-fg ${CHAT_LINK_TEXT_CLASS} ${
            change.kind === "deleted" ? "line-through" : ""
          }`}
        >
          {name}
        </button>
        <span className="min-w-0 flex-1 truncate text-caption text-fg-subtle">
          {parentDir(change.path)}
        </span>
        {change.kind !== "modified" && (
          <span className="shrink-0 text-micro text-fg-subtle">{t(`changes.${change.kind}`)}</span>
        )}
        <span className="flex shrink-0 items-center gap-1 font-mono text-micro tabular-nums">
          <ChangeStats change={change} />
        </span>
        {exists && canDiff && (
          <button
            type="button"
            data-testid="edit-change-compare"
            onClick={() => void openFileDiff(change.path, DIFF_BASE.THREAD).catch(() => undefined)}
            title={t("changes.compare")}
            aria-label={t("changes.compare")}
            className={ICON_BUTTON}
          >
            <GitCompareArrows size={12} />
          </button>
        )}
        {exists && <OpenInEditorMenu path={change.path} onOpenBuiltin={() => openChanged(true)} />}
        <button
          type="button"
          disabled={disabled}
          onClick={() => onUndo(change.path)}
          title={t("changes.undo")}
          aria-label={t("changes.undo")}
          className={ICON_BUTTON}
        >
          <RotateCcw size={12} />
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => onKeep(change.path)}
          title={t("changes.keep")}
          aria-label={t("changes.keep")}
          className={ICON_BUTTON}
        >
          <Check size={12} />
        </button>
      </div>
      {open && canDiff && (
        <div className="mb-1 ml-5">
          <ChangeDiff threadId={threadId} change={change} />
        </div>
      )}
    </li>
  );
});
