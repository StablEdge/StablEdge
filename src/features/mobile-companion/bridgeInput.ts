/**
 * 宿主投影的输入（齐5）：把投影要用的桌面状态原样拼成 Rust `BridgeInput`，经 `mobile_bridge_input`
 * 交给宿主；快照、增量、待处理项、消息窗口都由宿主那套 `business::view` 算。
 *
 * - 段落按落盘形状（camelCase）原样给，宿主从段里现算标题、状态、待处理项与呈现提示，`hints` 留空；
 * - 待确定项给待答表原样（`decision_items`），宿主算 `d:` 并与活的 `q:` 去重，`needs` 留空；
 * - activity / artifacts / setting / safety / 续跑计划这些依赖别的 store 的，这里算好原样透传
 *   （activity 已带用量 `context`，`usage` 留空）；
 * - `now` / `online` / `viewing` 由宿主自己维护，这里给占位；
 * - 段落只给尾巴与待处理段，实际送宿主的那份还把段落没变的对话省掉（bridgeInputTail.ts）。
 */
import type { BridgeInput, JsonValue, ProjectInput, ThreadInput } from "../../generated/commands";
import type { ChatSegment, Thread } from "../../entities/chat/types";
import { isWorkspaceArchived } from "../../entities/workspace/visibleWorkspaces";
import { getLocale } from "../../i18n";
import { useCardTimeoutStore } from "../../stores/cardTimeoutStore";
import { useChatStore } from "../../stores/chatStore";
import { useQueuedMessageStore } from "../../stores/queuedMessageStore";
import { currentWorkspaceRoot } from "../../stores/workspacePath";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { useSidebarFolderStore } from "../chat/sidebarFolders/sidebarFolderStore";
import { usePendingQuestionsStore } from "../issues/questions/pendingQuestionsStore";
import { safetySummaryOf } from "../thread-safety/safetySummary";
import { activityOf } from "./bridgeActivity";
import { artifactsSummary } from "./bridgeArtifacts";
import { answeredDecisionIds } from "./bridgeDecisions";
import { conversationSetting } from "./bridgeModels";
import {
  sentRecord,
  tailSegments,
  unchangedSince,
  type SentSegments,
  type SentThreads,
} from "./bridgeInputTail";
import { segmentsOf } from "./bridgeView";
import { knownAttachmentSizes } from "./messageAttachments";
import { resumableOf } from "./resumable";

/** 桌面状态里的普通对象 / 数组原样当 JSON 交给宿主（invoke 本来就按 JSON 序列化）。 */
const json = (value: unknown): JsonValue => value as JsonValue;

/** 没载入段落的对话共用一份空数组，前后两次是同一份，算没变。 */
const NO_SEGMENTS: readonly ChatSegment[] = [];

function harnessOf(thread: Thread, streaming: boolean): ThreadInput["harness"] {
  const chat = useChatStore.getState();
  const resumable = resumableOf({
    segments: segmentsOf(thread.id),
    streaming,
    retryableError: Boolean(chat.errorNoticeByThread[thread.id]?.decision.canRetry),
  });
  if (resumable?.kind !== "harness") return null;
  return { plan_id: resumable.plan_id, revision: resumable.revision, todo: resumable.todo ?? null };
}

/** 一条对话的输入；`sent` 为发往宿主的段落（尾巴，或段落没变时的空数组）。 */
function threadInput(thread: Thread, sent: readonly ChatSegment[]): ThreadInput {
  const chat = useChatStore.getState();
  const segments = segmentsOf(thread.id);
  const streaming = Boolean(chat.streamingByThread[thread.id]);
  const notice = chat.errorNoticeByThread[thread.id];
  const queue = useQueuedMessageStore.getState().queueByThread[thread.id] ?? [];
  const setting = conversationSetting(thread.id);
  const safety = safetySummaryOf(thread.id);
  return {
    meta: {
      id: thread.id,
      title: thread.title,
      updated_at: thread.updatedAt,
      is_pinned: Boolean(thread.isPinned),
      workspace_uuid: thread.workspaceUuid ?? null,
    },
    segments: sent.map(json),
    streaming,
    mode_transitioning: Boolean(chat.modeTransitioningByThread?.[thread.id]),
    status_text: chat.statusTextByThread[thread.id] ?? null,
    error_notice: notice ? { can_retry: Boolean(notice.decision.canRetry) } : null,
    queue: queue.map((item) => ({ id: item.id, content: item.options.content })),
    activity: json(activityOf(thread.id, segments)),
    usage: null,
    artifacts: json(artifactsSummary(thread.id) ?? null),
    folder_id: useSidebarFolderStore.getState().folderIdByThread[thread.id] ?? null,
    setting: { model_key: setting.model_key, effort: setting.effort, mode: setting.mode },
    safety: {
      level: safety.thread_safety_level,
      source: safety.thread_safety_source,
      expires_at: safety.thread_safety_expires_at,
      revision: safety.thread_safety_revision,
    },
    harness: harnessOf(thread, streaming),
    hints: {},
  };
}

function projectInputs(): ProjectInput[] {
  const workspaces = useWorkspaceStore.getState().state?.workspaces ?? [];
  const folders = useSidebarFolderStore.getState().foldersByWorkspace;
  return workspaces.map((workspace) => ({
    id: workspace.uuid,
    name: workspace.name,
    pinned: workspace.is_pinned === true,
    kind: workspace.kind || null,
    archived: isWorkspaceArchived(workspace),
    folders: (folders[workspace.uuid] ?? []).map(({ id, name, icon, color, pinned }) => ({
      id,
      name,
      icon,
      color,
      pinned: Boolean(pinned),
    })),
  }));
}

/** 当前桌面状态的一份完整投影输入（每条对话都带段落，段落只给尾巴与待处理段）。 */
export function buildBridgeInput(): BridgeInput {
  const threads = useChatStore.getState().threads.map((thread) => {
    const source = segmentsOf(thread.id) ?? NO_SEGMENTS;
    return threadInput(thread, tailSegments(source, thread).segments);
  });
  return { ...sharedInput(), threads, segments_unchanged: [] };
}

/** 实际送宿主的一份与宿主收下后要记住的段落记录。 */
export type HostInput = { input: BridgeInput; sent: Map<string, SentSegments> };

/**
 * 实际送宿主的一份：段落和 `before`（宿主已收下的记录）相比没变的对话不带段落、列进
 * `segments_unchanged`；其余字段每条对话照常带。`sent` 要等宿主收下（返回 true）才能当作下一次的 `before`。
 */
export function buildHostInput(before: SentThreads, now: number = Date.now()): HostInput {
  const sent = new Map<string, SentSegments>();
  const unchanged: string[] = [];
  const threads = useChatStore.getState().threads.map((thread) => {
    const source = segmentsOf(thread.id) ?? NO_SEGMENTS;
    const previous = before.get(thread.id);
    if (previous && unchangedSince(previous, source)) {
      sent.set(thread.id, previous);
      unchanged.push(thread.id);
      return threadInput(thread, NO_SEGMENTS);
    }
    const tail = tailSegments(source, thread, previous?.extra, now);
    sent.set(thread.id, sentRecord(source, tail.extra));
    return threadInput(thread, tail.segments);
  });
  return { input: { ...sharedInput(), threads, segments_unchanged: unchanged }, sent };
}

/** 对话以外的字段。 */
function sharedInput(): Omit<BridgeInput, "threads" | "segments_unchanged"> {
  const timeouts = useCardTimeoutStore.getState();
  return {
    now: Date.now(),
    online: [],
    needs: [],
    decision_items: usePendingQuestionsStore.getState().items.map(json),
    locale: getLocale(),
    workspace_root: currentWorkspaceRoot(),
    answered_decisions: answeredDecisionIds(),
    viewing: {},
    projects: projectInputs(),
    card_timeouts: {
      loaded: timeouts.loaded,
      untimed: [...timeouts.untimed],
      confirmed_untimed: [...timeouts.confirmedUntimed],
      released_at: Object.fromEntries(
        Object.entries(timeouts.releasedAt).filter((entry): entry is [string, number[]] =>
          Array.isArray(entry[1]),
        ),
      ),
    },
    attachment_sizes: Object.fromEntries(knownAttachmentSizes()),
  };
}
