/**
 * 子代理对话（方案 §2.2、§2.3、§2.5）：worker_spawned / worker_state / worker_done 里与对话相关的部分。
 *
 * - 卡片（`streamWorkers`）与子代理标签（`subagentTabs`）都记下能力（steerable / dialog / interactive）
 *   和当前 phase：运行中 → 等主 Agent 回答（waiting，带问题）→ 已交付可续聊（idle）。
 * - 插话（worker_state.steer，来自用户或主 Agent）作为一条用户段写进子代理隐藏线程，标为「运行中补充」；
 *   之后的实况另起一个回合，界面上插话排在它之后的实况之前。回合序号从子线程已有的插话段现算，
 *   前端重载、后台事件回放后仍然一致；同一条插话按 steer_id 只写一次。
 */
import type { ChatSegment, SubagentDialogState, SubagentQuestion } from "../../entities/chat/types";
import { subagentThreadId } from "../../entities/chat/types";
import { noteWorkerPhase } from "../../features/subagent-dialog/sessionLive";
import { noteWorkerWaiting } from "../../features/subagent-dialog/sessionWaiting";
import type { ChatState } from "../chatState";
import { scheduleStreamingSave } from "../chatPersistence";
import { createSegment, getNextSeqNo, sortSegments } from "../renderTurns";
import type { StreamContext } from "./streamSegments";
import { reviveReleasedSubagentThread } from "./streamSubagentHydrate";

/** worker_state.phase（跨进程契约，sidecar `subagent_runtime.constants.PHASE_*`）。 */
export const WORKER_PHASE_RUNNING = "running";
export const WORKER_PHASE_WAITING = "waiting";
export const WORKER_PHASE_IDLE = "idle";
/** 前端自记的终态：这一轮已结束且没挂起可续聊的实例（sidecar 不发这个 phase）。 */
export const WORKER_PHASE_ENDED = "ended";
/** worker_spawned.source：用户在子代理标签页里续聊的一轮（Definition head 的 from）。 */
export const SUBAGENT_SOURCE_USER = "user";
export const SUBAGENT_SOURCE_MAIN = "main";

const SUB_TURN_RUN_SUFFIX = "-run";
const SUB_TURN_STEER_SUFFIX = "-steer";

/** 插话段 metadata 的键。 */
export const SUBAGENT_STEER_METADATA_KEY = "subagentSteer";

const STEER_TURN_PATTERN = new RegExp(
  `${SUB_TURN_STEER_SUFFIX}-(${SUBAGENT_SOURCE_MAIN}|${SUBAGENT_SOURCE_USER})-\\d+$`,
);

/** 子线程里一条插话的来源（main / user）；不是插话回合时为 null。渲染时只拿得到 turn id。 */
export function steerSourceOfTurn(turnId: string | null | undefined): string | null {
  return STEER_TURN_PATTERN.exec(turnId ?? "")?.[1] ?? null;
}

function steerTurnPrefix(subTid: string, workerId: string): string {
  return `${subTid}-${workerId}${SUB_TURN_STEER_SUFFIX}-`;
}

/** 这个 worker 在子线程里已有的插话数（每条插话占一个回合）。 */
function steerCount(segments: readonly ChatSegment[], subTid: string, workerId: string): number {
  const prefix = steerTurnPrefix(subTid, workerId);
  const turns = new Set<string>();
  for (const segment of segments) {
    if (segment.turnId?.startsWith(prefix)) turns.add(segment.turnId);
  }
  return turns.size;
}

/** 子线程里这一轮实况的 turn id；每有一条插话，之后的实况另起一个回合。 */
export function subagentRunTurnId(
  subTid: string,
  workerId: string,
  segments: readonly ChatSegment[] = [],
): string {
  const round = steerCount(segments, subTid, workerId);
  return `${subTid}-${workerId}${SUB_TURN_RUN_SUFFIX}${round ? `-${round}` : ""}`;
}

function childThreadOf(evt: Record<string, unknown>, workerId: string): string {
  return (
    (typeof evt.instance_thread_id === "string" && evt.instance_thread_id) ||
    subagentThreadId(workerId)
  );
}

/** worker_spawned 里的对话能力；这一轮从运行中开始。 */
export function spawnDialogFields(evt: Record<string, unknown>): SubagentDialogState {
  return {
    phase: WORKER_PHASE_RUNNING,
    steerable: evt.steerable === true,
    dialog: evt.dialog === true,
    interactive: evt.interactive === true,
    question: undefined,
  };
}

function parseQuestion(raw: unknown): SubagentQuestion | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  const question = typeof value.question === "string" ? value.question : "";
  if (!question) return undefined;
  return {
    questionId: typeof value.question_id === "string" ? value.question_id : "",
    question,
    options: Array.isArray(value.options)
      ? value.options.filter((item): item is string => typeof item === "string")
      : [],
  };
}

/** worker_state 对卡片 / 标签的补丁；与对话无关的帧（如 queued 排队位置）返回空对象。 */
export function stateDialogPatch(evt: Record<string, unknown>): Partial<SubagentDialogState> {
  if (evt.answer && typeof evt.answer === "object") {
    return { phase: WORKER_PHASE_RUNNING, question: undefined };
  }
  if (evt.phase === WORKER_PHASE_WAITING) {
    const question = parseQuestion(evt.question);
    return question ? { phase: WORKER_PHASE_WAITING, question } : {};
  }
  if (evt.phase === WORKER_PHASE_IDLE) {
    return {
      phase: WORKER_PHASE_IDLE,
      question: undefined,
      dialog: evt.dialog === true,
      interactive: evt.interactive === true,
    };
  }
  if (evt.phase === WORKER_PHASE_RUNNING) return { phase: WORKER_PHASE_RUNNING };
  return {};
}

function patchTab(
  ctx: StreamContext,
  subTid: string,
  workerId: string,
  patch: Partial<SubagentDialogState>,
) {
  if (Object.keys(patch).length === 0) return;
  ctx.set((s: ChatState) => {
    const tab = s.subagentTabs?.[subTid];
    // 只认实例最近一轮：上一轮迟到的帧不能把正在跑的新一轮标回空闲。重载后从卡片回填、
    // 还没有 phase 的标签不知道哪一轮最新，以先到的帧为准。
    if (!tab || (tab.workerId && tab.phase && tab.workerId !== workerId)) return {};
    // 重复的 worker_done（后台缓冲会多存一份）不能把已挂起可续聊的实例降成只读。
    if (patch.phase === WORKER_PHASE_ENDED && tab.phase === WORKER_PHASE_IDLE) return {};
    const next = { ...tab, ...patch, workerId };
    // 状态变了，上一次发送被拒的提示就不再适用。
    if (patch.phase && patch.phase !== tab.phase) next.dialogError = undefined;
    return { subagentTabs: { ...s.subagentTabs, [subTid]: next } };
  });
}

function appendSteer(
  ctx: StreamContext,
  subTid: string,
  workerId: string,
  raw: Record<string, unknown>,
) {
  const text = typeof raw.text === "string" ? raw.text : "";
  if (!text) return;
  const source = raw.source === SUBAGENT_SOURCE_USER ? SUBAGENT_SOURCE_USER : SUBAGENT_SOURCE_MAIN;
  const steerId = typeof raw.steer_id === "string" ? raw.steer_id : "";
  reviveReleasedSubagentThread(ctx, subTid);
  let appended = false;
  ctx.set((s: ChatState) => {
    const current = s.segmentsByThread[subTid] || [];
    if (steerId && current.some((segment) => steerIdOf(segment) === steerId)) return {};
    appended = true;
    const round = steerCount(current, subTid, workerId) + 1;
    const turnId = `${steerTurnPrefix(subTid, workerId)}${source}-${round}`;
    const segment: ChatSegment = createSegment(
      subTid,
      turnId,
      getNextSeqNo(current),
      "user",
      "user",
      text,
      {
        metadata: {
          [SUBAGENT_STEER_METADATA_KEY]: {
            source,
            lateAnswer: raw.late_answer === true,
            steerId,
          },
        },
      },
    );
    return {
      segmentsByThread: { ...s.segmentsByThread, [subTid]: sortSegments([...current, segment]) },
    };
  });
  const segments = ctx.get().segmentsByThread[subTid];
  if (appended && segments?.length) scheduleStreamingSave(subTid, segments);
}

function steerIdOf(segment: ChatSegment): string {
  const meta = segment.metadata?.[SUBAGENT_STEER_METADATA_KEY];
  if (!meta || typeof meta !== "object") return "";
  const id = (meta as Record<string, unknown>).steerId;
  return typeof id === "string" ? id : "";
}

/** worker_state 的子线程 / 标签部分（卡片部分在 `streamWorkers.handleWorkerState`）。 */
export function handleSubagentDialogState(evt: Record<string, unknown>, ctx: StreamContext) {
  const workerId = (typeof evt.worker_id === "string" && evt.worker_id) || "";
  if (!workerId) return;
  const subTid = childThreadOf(evt, workerId);
  if (evt.steer && typeof evt.steer === "object") {
    appendSteer(ctx, subTid, workerId, evt.steer as Record<string, unknown>);
  }
  const patch = stateDialogPatch(evt);
  if (patch.phase) {
    noteWorkerWaiting(workerId, patch.phase === WORKER_PHASE_WAITING);
    noteWorkerPhase(workerId, patch.phase);
  }
  patchTab(ctx, subTid, workerId, patch);
}

/** worker_done：这一轮结束。可续聊时随后会到 phase=idle 的 worker_state，把标签改回可输入。 */
export function markSubagentEnded(evt: Record<string, unknown>, ctx: StreamContext) {
  const workerId = (typeof evt.worker_id === "string" && evt.worker_id) || "";
  if (!workerId) return;
  noteWorkerWaiting(workerId, false);
  noteWorkerPhase(workerId, WORKER_PHASE_ENDED);
  patchTab(ctx, childThreadOf(evt, workerId), workerId, {
    phase: WORKER_PHASE_ENDED,
    question: undefined,
  });
}
