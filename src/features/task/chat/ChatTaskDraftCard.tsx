/**
 * 对话页任务档的任务草稿卡片：节点链概览 + 保存 / 在任务中心打开。
 *
 * 一个会话可有多个任务：每个任务只有最新一张卡片可操作，更早的卡片是当时那一轮的
 * 快照；整个会话最新的那张标「当前任务」，后续改图作用于它。
 */
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { ArrowRight, ExternalLink, Save, Workflow } from "../../../shared/ui/icons";
import {
  ChatTaskCardHeader,
  ChatTaskCardShell,
} from "../../../components/Chat/chatCards/ChatTaskCardShell";
import { StatusTag } from "../../../shared/ui/StatusTag";
import {
  CHAT_BLOCK_FOOTER_CLASS,
  CHAT_BLOCK_ICON_CLASS,
  CHAT_BLOCK_ICON_SIZE,
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_ICON_SIZE,
  CHAT_BUTTON_PRIMARY_CLASS,
  CHAT_HINT_TAG_CLASS,
} from "../../chat/surface/chatSurfaceStyles";
import { useChatStore } from "../../../stores/chatStore";
import { scheduleSave } from "../../../stores/chatPersistence";
import { useTaskOpenRequestStore } from "../../../stores/taskOpenRequestStore";
import { flowToTaskGraph, taskGraphTopoTypes, taskNodeLabel } from "../graphAdapter";
import { useTaskGraphStore } from "../taskGraphStore";
import type { TaskMetaForm } from "../types";
import { scheduleText as scheduleSummaryText } from "../templates/scheduleText";
import {
  draftDisplayName,
  latestTaskDraftSegment,
  readTaskDraft,
  saveChatTaskDraft,
  TaskDraftConflictError,
  type ChatTaskDraft,
} from "./chatTaskDraft";

const ANCHOR_NODE_TYPES = new Set(["start", "end"]);

function writeDraftSegment(threadId: string, segmentId: string, draft: ChatTaskDraft): void {
  useChatStore.setState((s) => ({
    segmentsByThread: {
      ...s.segmentsByThread,
      [threadId]: (s.segmentsByThread[threadId] || []).map((segment) =>
        segment.id === segmentId
          ? { ...segment, metadata: { ...segment.metadata, taskDraft: draft } }
          : segment,
      ),
    },
  }));
  scheduleSave(threadId, useChatStore.getState().segmentsByThread[threadId] || []);
}

function scheduleText(meta: TaskMetaForm, t: TFunction<"tasks">): string {
  return scheduleSummaryText(t, meta.scheduleKind, meta.scheduleExpr);
}

export function ChatTaskDraftCard({
  threadId,
  segmentId,
}: {
  threadId: string;
  segmentId: string;
}) {
  const { t } = useTranslation("tasks");
  // 只取本卡关心的值：订阅整个段数组会让每张草稿卡随流式合帧逐帧重渲。
  const segment = useChatStore((s) =>
    s.segmentsByThread[threadId]?.find((item) => item.id === segmentId),
  );
  const draft = segment ? readTaskDraft(segment) : null;
  const isLatest = useChatStore((s) => {
    const segments = s.segmentsByThread[threadId];
    return Boolean(
      segments && draft && latestTaskDraftSegment(segments, draft.taskId)?.id === segmentId,
    );
  });
  const isCurrent = useChatStore((s) => {
    const segments = s.segmentsByThread[threadId];
    return Boolean(segments && latestTaskDraftSegment(segments)?.id === segmentId);
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chain = useMemo(
    () => (draft ? taskGraphTopoTypes(flowToTaskGraph(draft.nodes, draft.edges)) : []),
    [draft],
  );
  if (!draft) return null;

  const stepTypes = chain.filter((type) => !ANCHOR_NODE_TYPES.has(type));
  const status = !draft.savedAt
    ? t("chatDraft.unsaved")
    : draft.dirty
      ? t("chatDraft.modified")
      : t("chatDraft.saved");

  /** 返回可打开的任务 ID；冲突时任务中心的版本为准，仍可打开。 */
  const save = async (): Promise<string | null> => {
    setBusy(true);
    setError(null);
    try {
      const saved = await saveChatTaskDraft(draft);
      writeDraftSegment(threadId, segmentId, saved.draft);
      return saved.draft.taskId;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return e instanceof TaskDraftConflictError ? draft.taskId : null;
    } finally {
      setBusy(false);
    }
  };

  const openInTaskCenter = async () => {
    const taskId = draft.savedAt && !draft.dirty ? draft.taskId : await save();
    if (taskId) {
      useTaskOpenRequestStore.getState().requestOpen(taskId);
      return;
    }
    // 没过保存校验（如 agent 节点还没选模型）：带着草稿进画布，在那里补完再保存。
    useTaskGraphStore.getState().openSession({
      taskId: draft.taskId,
      isNew: !draft.savedAt,
      createdAt: draft.createdAt,
      workspace: draft.workspace ?? null,
      meta: { ...draft.meta, name: draftDisplayName(draft) },
      nodes: draft.nodes,
      edges: draft.edges,
    });
    useTaskOpenRequestStore.getState().requestOpen(draft.taskId, true);
  };

  return (
    <ChatTaskCardShell>
      <ChatTaskCardHeader
        icon={<Workflow size={CHAT_BLOCK_ICON_SIZE} className={CHAT_BLOCK_ICON_CLASS} />}
        title={draftDisplayName(draft)}
        meta={`${scheduleText(draft.meta, t)} · ${isLatest ? status : t("chatDraft.superseded")}`}
        trailing={
          isCurrent ? <StatusTag tone="run">{t("chatDraft.current")}</StatusTag> : undefined
        }
        description={draft.meta.description.trim() || undefined}
      />
      <div className="flex flex-wrap items-center gap-1.5 px-4 py-3 text-caption">
        {stepTypes.length === 0 ? (
          <span className="text-fg-subtle">{t("chatDraft.empty")}</span>
        ) : (
          stepTypes.map((type, index) => (
            <span key={`${type}-${index}`} className="flex items-center gap-1.5">
              {index > 0 && <ArrowRight size={CHAT_BUTTON_ICON_SIZE} className="text-fg-subtle" />}
              <span className={CHAT_HINT_TAG_CLASS}>{taskNodeLabel(type)}</span>
            </span>
          ))
        )}
      </div>
      {isLatest && (
        <div className={`${CHAT_BLOCK_FOOTER_CLASS} justify-end`}>
          {error && <span className="mr-auto text-caption text-danger break-all">{error}</span>}
          <button
            type="button"
            disabled={busy || (Boolean(draft.savedAt) && !draft.dirty)}
            onClick={() => void save()}
            className={CHAT_BUTTON_GHOST_CLASS}
          >
            <Save size={CHAT_BUTTON_ICON_SIZE} />
            {busy ? t("action.saving") : t("chatDraft.save")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void openInTaskCenter()}
            className={CHAT_BUTTON_PRIMARY_CLASS}
          >
            <ExternalLink size={CHAT_BUTTON_ICON_SIZE} />
            {t("chatDraft.open")}
          </button>
        </div>
      )}
    </ChatTaskCardShell>
  );
}
