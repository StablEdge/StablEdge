import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FileDiff } from "../../../shared/ui/icons";
import { useChatStore } from "../../../stores/chatStore";
import {
  editBatchesFor,
  editChangesFor,
  useEditChangesStore,
} from "../../../stores/editChangesStore";
import { DOCK_BUTTON } from "../composerDock";
import { DockChip } from "../dock-chips/DockChip";
import { DOCK_CHIP_ICON_SIZE } from "../dock-chips/constants";
import { EditBatchList } from "./EditBatchList";
import { EditChangeRow, LineStats } from "./EditChangeRow";

/** 错误只记原始信息、渲染时再翻译：操作回调不依赖 `t`，引用才能保持稳定。 */
type BarError = { kind: "actionFailed"; message: string } | { kind: "undoFailed"; count: number };

/**
 * 输入框上方停靠条里的改动汇总胶囊：本对话自上次"保留"以来改过的文件，可逐个或整体撤销 / 保留，
 * 泡泡里展开某个文件看基线到当前的完整对比。
 *
 * 回答进行中不许撤销 / 保留：agent 可能正要接着写同一个文件，此时还原会和它互相覆盖。
 *
 * memo：输入框按键会让整个停靠区重渲染，这里只在对话、改动列表或自身状态变化时才渲染；
 * 传给每一行的回调都是稳定引用，行组件（同样 memo）不会因为父组件重渲染而全部重画。
 */
export const EditChangesBar = memo(function EditChangesBar({
  threadId,
  active,
}: {
  threadId: string | null;
  active: boolean;
}) {
  const { t } = useTranslation("chat");
  const changes = useEditChangesStore((state) => editChangesFor(state, threadId));
  const batches = useEditChangesStore((state) => editBatchesFor(state, threadId));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<BarError | null>(null);
  // 本对话的真实流式状态：视图那份按 active 门控，切走时会假装一轮结束、提前刷新改动。
  const isStreaming = useChatStore((state) =>
    threadId ? Boolean(state.streamingByThread[threadId]) : false,
  );
  const wasStreamingRef = useRef(isStreaming);

  useEffect(() => {
    if (!threadId || !active) return;
    void useEditChangesStore
      .getState()
      .refresh(threadId)
      .catch(() => undefined);
  }, [threadId, active]);

  useEffect(() => {
    const finished = wasStreamingRef.current && !isStreaming;
    wasStreamingRef.current = isStreaming;
    if (finished && threadId) useEditChangesStore.getState().scheduleRefresh(threadId);
  }, [isStreaming, threadId]);

  const run = useCallback(async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError({ kind: "actionFailed", message: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }, []);
  const undo = useCallback(
    async (paths?: string[]) => {
      if (!threadId) return;
      await run(async () => {
        const result = await useEditChangesStore.getState().undo(threadId, paths);
        if (result.failed.length > 0) {
          setError({ kind: "undoFailed", count: result.failed.length });
        }
      });
    },
    [run, threadId],
  );
  const undoBatch = useCallback(
    async (batchId: string) => {
      if (!threadId) return;
      await run(async () => {
        const result = await useEditChangesStore.getState().undoBatch(threadId, batchId);
        if (result.failed.length > 0) {
          setError({ kind: "undoFailed", count: result.failed.length });
        }
      });
    },
    [run, threadId],
  );
  const keep = useCallback(
    async (paths?: string[]) => {
      if (!threadId) return;
      await run(() => useEditChangesStore.getState().keep(threadId, paths));
    },
    [run, threadId],
  );
  // 每一行、批次列表共用的稳定回调：按路径 / 批次 id 传参，不为每行新建闭包。
  const undoPath = useCallback((path: string) => void undo([path]), [undo]);
  const keepPath = useCallback((path: string) => void keep([path]), [keep]);
  const undoBatchById = useCallback((batchId: string) => void undoBatch(batchId), [undoBatch]);
  const totals = useMemo(
    () =>
      changes.reduce(
        (sum, change) => ({
          added: sum.added + change.added,
          removed: sum.removed + change.removed,
        }),
        { added: 0, removed: 0 },
      ),
    [changes],
  );

  if (!threadId || changes.length === 0) return null;

  const disabled = busy || isStreaming;
  const lockedTitle = isStreaming ? t("changes.lockedWhileStreaming") : undefined;

  const title = t("changes.files", { count: changes.length });
  const errorText = error
    ? error.kind === "undoFailed"
      ? t("changes.undoFailed", { count: error.count })
      : t("changes.actionFailed", { message: error.message })
    : null;
  const actions = (
    <span className="flex items-center gap-1" title={lockedTitle}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => void undo()}
        className={DOCK_BUTTON.secondary}
      >
        {t("changes.undoAll")}
      </button>
      <button
        type="button"
        disabled={disabled}
        onClick={() => void keep()}
        className={DOCK_BUTTON.primary}
      >
        {t("changes.keepAll")}
      </button>
    </span>
  );

  // 报错顶替胶囊上的次要文字：泡泡没开也看得到哪一步失败了。
  return (
    <DockChip
      kind="changes"
      testId="edit-changes"
      icon={<FileDiff size={DOCK_CHIP_ICON_SIZE} />}
      segments={[
        { id: "title", content: title },
        { id: "stats", content: <LineStats counts={totals} variant="caption" /> },
        errorText
          ? {
              id: "error",
              content: errorText,
              secondary: true,
              className: "text-danger",
              title: errorText,
            }
          : { id: "hint", content: t("dock.chip.changesHint"), secondary: true },
      ]}
      quickActions={actions}
      bubble={{ title, end: <LineStats counts={totals} variant="caption" /> }}
    >
      {errorText && <p className="px-1.5 pb-1 text-caption text-danger">{errorText}</p>}
      <ul className="space-y-0.5" title={lockedTitle}>
        <li>
          <EditBatchList batches={batches} disabled={disabled} onUndo={undoBatchById} />
        </li>
        {changes.map((change) => (
          <EditChangeRow
            key={change.path}
            threadId={threadId}
            change={change}
            disabled={disabled}
            onUndo={undoPath}
            onKeep={keepPath}
          />
        ))}
      </ul>
    </DockChip>
  );
});
