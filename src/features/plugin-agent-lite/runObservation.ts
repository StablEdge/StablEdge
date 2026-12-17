/**
 * 插件发起的一轮在流上的观察态（契约 §4.1、§10 第 3、4 条），按宿主 stream id 索引：
 * 攒 `delta`、记终止帧带来的结局与本轮用量、受理前暂扣进度事件。
 *
 * - 进度事件（delta / tool / waiting）经 {@link emitRunProgress}：`started` 发出之前先暂扣，
 *   受理时（{@link markRunAccepted}）按到达顺序放出，保证插件先看到 `started`。
 * - 终态事件（completed / failed / stopped / rejected）只经 {@link emitRunTerminal}：每一轮恰好一个，
 *   发之前先把攒着的 delta 推出去，发完结束观察（之后到的帧一律不再产生事件）。
 *
 * 流式分发入口经帧观察间接引用本模块：这里不能 import store / `liteHost`，否则和 chatStore 成环。
 */
import { PLUGIN_AGENT_LITE_DELTA_INTERVAL_MS, PLUGIN_AGENT_LITE_RUN_PHASE } from "./constants";
import { getRun, PLUGIN_AGENT_LITE_RUN_STATUS, updateRun } from "./runRegistry";
import { emitPluginAgentLiteRunEvent } from "./runEvents";
import type { PluginAgentLiteRunEvent } from "./types";

const PHASE = PLUGIN_AGENT_LITE_RUN_PHASE;

/** 终止帧带来的结局；没观察到终止帧（撤回、流被替换）时为 null，按 stopped 结束。 */
export type RunOutcome = typeof PHASE.COMPLETED | typeof PHASE.FAILED | typeof PHASE.STOPPED;

/** 同一模型迭代的连续正文合成一块：撤回按 `model_iteration_id` 丢掉还没推出去的那部分。 */
interface DeltaChunk {
  iterationId: string;
  text: string;
}

export interface RunObservation {
  runId: string;
  instanceId: string;
  threadId: string;
  streamId: string;
  /** 受理前（`started` 还没发）暂扣的进度事件；受理后为 null，直接发。 */
  held: PluginAgentLiteRunEvent[] | null;
  delta: DeltaChunk[];
  deltaTimer: ReturnType<typeof setTimeout> | null;
  outcome: RunOutcome | null;
  /** 本条流最初的 assistant 回合 id（终止帧时记下）：取本轮最终回复段用。 */
  turnId: string;
  /** 本轮主对话的模型调用合计（含辅助调用），不含子代理；0 表示没拿到用量。 */
  totalTokens: number;
  /** call id → 工具名：`tool_start` / `tool_result` 帧没带工具名时回落。 */
  toolNames: Map<string, string>;
}

const byStream = new Map<string, RunObservation>();

/** 观察中的这一轮（结束观察后为 undefined）。 */
export function runObservationOf(runId: string): RunObservation | undefined {
  // 只有在跑的插件运行才在这里，条数很少；逐帧路径不走这里（逐帧按 stream id 直接取）。
  for (const observation of byStream.values()) {
    if (observation.runId === runId) return observation;
  }
  return undefined;
}

function endObservation(observation: RunObservation): void {
  if (observation.deltaTimer !== null) clearTimeout(observation.deltaTimer);
  observation.deltaTimer = null;
  observation.delta = [];
  observation.held = null;
  if (byStream.get(observation.streamId) === observation) byStream.delete(observation.streamId);
}

/** 发送链路给出本轮的 stream id 时开始观察（早于受理：本流首帧也可能就是受理确认点）。 */
export function observeRunStream(runId: string, streamId: string): void {
  const run = getRun(runId);
  if (!run || run.terminalSent || run.status === PLUGIN_AGENT_LITE_RUN_STATUS.ENDED) return;
  dropRunObservation(runId);
  byStream.set(streamId, {
    runId,
    instanceId: run.instanceId,
    threadId: run.threadId,
    streamId,
    held: [],
    delta: [],
    deltaTimer: null,
    outcome: null,
    turnId: "",
    totalTokens: 0,
    toolNames: new Map(),
  });
}

/** 逐帧挂点用：没有插件运行在观察时是一次 Map 查找。 */
export function observationOfStream(streamId: string): RunObservation | undefined {
  return byStream.get(streamId);
}

/** 没受理（被拒 / 判忙重排）或不再需要事件：结束观察，不发任何事件。 */
export function dropRunObservation(runId: string): void {
  const observation = runObservationOf(runId);
  if (observation) endObservation(observation);
}

/** `started` 已发：放出受理前暂扣的进度事件，之后直接发。 */
export function markRunAccepted(runId: string): void {
  const observation = runObservationOf(runId);
  if (!observation?.held) return;
  const held = observation.held;
  observation.held = null;
  for (const event of held) emitPluginAgentLiteRunEvent(observation.instanceId, event);
}

/** 发一条进度事件（delta / tool / waiting）；受理前先暂扣。 */
export function emitRunProgress(observation: RunObservation, event: PluginAgentLiteRunEvent): void {
  if (observation.held) observation.held.push(event);
  else emitPluginAgentLiteRunEvent(observation.instanceId, event);
}

/** 立即把攒着的正文推成一条 delta（没有就不发）。 */
export function flushRunDelta(observation: RunObservation): void {
  if (observation.deltaTimer !== null) clearTimeout(observation.deltaTimer);
  observation.deltaTimer = null;
  const text = observation.delta.map((chunk) => chunk.text).join("");
  observation.delta = [];
  if (!text) return;
  emitRunProgress(observation, {
    runId: observation.runId,
    threadId: observation.threadId,
    phase: PHASE.DELTA,
    text,
  });
}

/** 攒一段主回复正文；按固定间隔合并推出。 */
export function appendRunDelta(
  observation: RunObservation,
  iterationId: string,
  text: string,
): void {
  const last = observation.delta[observation.delta.length - 1];
  if (last && last.iterationId === iterationId) last.text += text;
  else observation.delta.push({ iterationId, text });
  observation.deltaTimer ??= setTimeout(
    () => flushRunDelta(observation),
    PLUGIN_AGENT_LITE_DELTA_INTERVAL_MS,
  );
}

/** 模型撤回某次迭代的文本：已推出去的不补发更正（插件以 completed.text 为准），没推的丢掉。 */
export function retractRunDelta(observation: RunObservation, iterationId: string): void {
  observation.delta = observation.delta.filter((chunk) => chunk.iterationId !== iterationId);
  if (observation.delta.length > 0 || observation.deltaTimer === null) return;
  clearTimeout(observation.deltaTimer);
  observation.deltaTimer = null;
}

/**
 * 发这一轮的终态事件；已经发过（或运行态已重置、找不到这一轮）返回 false 且什么都不发。
 * 受理过的先推攒着的 delta；没受理的（`started` 没发）连同暂扣的进度事件一起丢掉。
 */
export function emitRunTerminal(runId: string, event: PluginAgentLiteRunEvent): boolean {
  const run = getRun(runId);
  if (!run || run.terminalSent) return false;
  updateRun(runId, { terminalSent: true });
  const observation = runObservationOf(runId);
  if (observation) {
    if (!observation.held) flushRunDelta(observation);
    endObservation(observation);
  }
  emitPluginAgentLiteRunEvent(run.instanceId, event);
  return true;
}

/** 登出 / 切账号 / 单测：清掉全部观察与 delta 定时器，不发任何事件。 */
export function resetRunObservations(): void {
  for (const observation of [...byStream.values()]) endObservation(observation);
  byStream.clear();
}
