/**
 * 主对话运行中插话（排队消息 ↑ 不打断当前生成）的回合与段约定。
 *
 * 一条流的 assistant 回合 id 是 root；每注入一条插话，插话写成独立用户回合
 * `${root}-steer-N`，之后的回答换到 `${root}-run-N`。落库顺序因此与模型看到的一致：
 * 工具结果 → 插话 → 回答；历史按回合归并时插话自成一条 human。
 */
import type { ChatSegment } from "./segmentTypes";

/** 插话正文上限（字符），与 sidecar `user_steer.USER_STEER_MAX_CHARS` 一致；超出改走停止并发送。 */
export const USER_STEER_MAX_CHARS = 20000;
/** 插话段 metadata 的键：`{ steerId }`。 */
export const USER_STEER_METADATA_KEY = "userSteer";
/** done 帧里没被看到的插话 id 列表（sidecar `user_steer.DONE_UNCONSUMED_KEY`）。 */
export const DONE_UNCONSUMED_STEER_IDS_FIELD = "unconsumed_steer_ids";

const RUN_SUFFIX = "-run-";
const STEER_SUFFIX = "-steer-";
/** 断流后补写的插话自成一个用户回合（已不知道它原本落在哪个续答回合前）。 */
export const LATE_STEER_TURN_PREFIX = "turn-user-steer";
const STEER_TURN_PATTERN = new RegExp(`${STEER_SUFFIX}\\d+$`);

/** sidecar `/steer` 的 outcome 取值。 */
export const USER_STEER_OUTCOME = {
  ACCEPTED: "accepted",
  ALREADY_APPLIED: "already_applied",
  NOT_RUNNING: "not_running",
  UNKNOWN: "unknown",
} as const;

export function steerRunTurnId(root: string, run: number): string {
  return `${root}${RUN_SUFFIX}${run}`;
}

export function steerUserTurnId(root: string, run: number): string {
  return `${root}${STEER_SUFFIX}${run}`;
}

const RUN_TURN_PATTERN = new RegExp(`${RUN_SUFFIX}\\d+$`);

/** 在途回合（可能已换成续答回合）对应的 root；运行态 `turnId` 插话后指向 `-run-N`。 */
export function streamRootTurnId(turnId: string | null | undefined): string | null {
  return turnId ? turnId.replace(RUN_TURN_PATTERN, "") : null;
}

/** `turnId` 是否属于以 `root` 为 assistant 回合的那条流（root 本身或插话后的续答回合）。 */
export function isTurnOfStream(turnId: string | null | undefined, root: string | null | undefined) {
  if (!turnId || !root) return false;
  return turnId === root || turnId.startsWith(`${root}${RUN_SUFFIX}`);
}

/** 是不是主对话插话的用户回合。渲染与导航只拿得到 turn id（宿主用户消息索引也只给 id）。 */
export function isUserSteerTurnId(turnId: string | null | undefined): boolean {
  if (!turnId) return false;
  return turnId.startsWith(`${LATE_STEER_TURN_PREFIX}-`) || STEER_TURN_PATTERN.test(turnId);
}

/** 插话段的 steer id；不是插话段时为 null。 */
export function userSteerIdOf(segment: Pick<ChatSegment, "metadata">): string | null {
  const raw = segment.metadata?.[USER_STEER_METADATA_KEY];
  if (!raw || typeof raw !== "object") return null;
  const steerId = (raw as { steerId?: unknown }).steerId;
  return typeof steerId === "string" && steerId ? steerId : null;
}

/** 一条流已写入的插话数（续接监听时据此恢复 run 序号）。 */
export function steerRunCount(segments: readonly ChatSegment[], root: string): number {
  const prefix = `${root}${STEER_SUFFIX}`;
  let max = 0;
  for (const segment of segments) {
    if (!segment.turnId.startsWith(prefix)) continue;
    const run = Number(segment.turnId.slice(prefix.length));
    if (Number.isInteger(run) && run > max) max = run;
  }
  return max;
}

/** sidecar 回传的一条已注入插话（`user_steer_applied` 帧与 `/steer` 已注入结果同形）。 */
export interface AppliedUserSteer {
  steerId: string;
  content: string;
  modelContent?: string;
  definitionState?: Record<string, unknown>;
}

function plainObject(raw: unknown): Record<string, unknown> | undefined {
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : undefined;
}

export function parseAppliedUserSteer(raw: unknown): AppliedUserSteer | null {
  const record = plainObject(raw);
  if (!record) return null;
  const steerId = typeof record.steer_id === "string" ? record.steer_id : "";
  const content = typeof record.content === "string" ? record.content : "";
  if (!steerId || !content) return null;
  const modelContent = typeof record.model_content === "string" ? record.model_content : "";
  const definitionState = plainObject(record.definition_state);
  return {
    steerId,
    content,
    ...(modelContent && modelContent !== content ? { modelContent } : {}),
    ...(definitionState ? { definitionState } : {}),
  };
}

export function parseUnconsumedSteerIds(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string" && !!id) : [];
}

/** 插话用户段的 metadata（modelContent / definitionState 与轮初用户段同口径，供历史回放）。 */
export function userSteerMetadata(applied: AppliedUserSteer): Record<string, unknown> {
  return {
    [USER_STEER_METADATA_KEY]: { steerId: applied.steerId },
    ...(applied.modelContent ? { modelContent: applied.modelContent } : {}),
    ...(applied.definitionState ? { definitionState: applied.definitionState } : {}),
  };
}
