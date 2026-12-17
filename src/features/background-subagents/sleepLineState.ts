/**
 * `sleep` 工具在对话里的单行状态判定（纯函数）：等待中 / 已唤醒 / 已停止等待 / 设置失败。
 *
 * 判定顺序（worker_id 优先取回执里的，回执没有时用 tool_call_id）：
 * 1. 在跑名单里有它：没到点是等待中，已过点是已唤醒（计时器已触发、正在送达）；
 * 2. 本会话内记过「过点才消失」（`woken`），或本对话已加载的段里有它的唤醒送达记录：已唤醒；
 * 3. 轮询过本对话（`polled`）仍找不到：已停止（点了 ✕ 或应用重启过）；
 * 4. 还没轮询过（刚打开对话）或没有对话 id：只按时间，没到点算等待中，过了点算已唤醒。
 * 已知误判：轮内送达不落库，刷新或重启后这类已唤醒的 sleep 会显示成已停止。
 */
import type { ChatSegment } from "../../entities/chat/types";
import type { BackgroundThreadState } from "./backgroundSubagentStore";
import {
  OUTPUT_TOOL_SLEEP,
  RESULT_FIELD_ERROR,
  RESULT_FIELD_MESSAGE,
  RESULT_FIELD_OK,
  RESULT_FIELD_REASON,
  RESULT_FIELD_WAKE_AT_MS,
} from "../chat/tool-output/constants";
import { asRecord, nonEmptyString, parseJsonOutput } from "../chat/tool-output/toolOutputJson";
import { SLEEP_JOB_KIND } from "./terminalBackground";

export interface SleepReceipt {
  workerId: string;
  seconds: number;
  reason: string;
  wakeAtMs: number;
}

export type SleepLineState =
  | { phase: "pending" }
  | { phase: "waiting" | "woke" | "stopped"; receipt: SleepReceipt }
  | { phase: "failed"; message: string };

export interface SleepLineInput {
  output?: string;
  turnEnded: boolean;
  toolCallId: string;
  threadId?: string | null;
  thread?: BackgroundThreadState;
  polled: boolean;
  woken: readonly string[];
  delivered: boolean;
  now: number;
}

/** 唤醒送达正文里每个任务段的 worker 行（`background_inbox._format_finished`）。 */
export const WAKE_WORKER_ID_PREFIX = "worker_id: ";

/** sleep 回执里另外两个字段（`app/tools/sleep_background.py`）。 */
const RESULT_FIELD_WORKER_ID = "worker_id";
const RESULT_FIELD_SECONDS = "seconds";

type Parsed = SleepReceipt | { error: string };

/** 解析 sleep 回执；认不出形状时返回 null，交回通用工具卡。 */
export function parseSleepOutput(output: string | undefined): Parsed | null {
  const parsed = asRecord(parseJsonOutput(output));
  if (!parsed) return null;
  const error = asRecord(parsed[RESULT_FIELD_ERROR]);
  if (error) {
    const message = nonEmptyString(error[RESULT_FIELD_MESSAGE]);
    return message ? { error: message } : null;
  }
  const wakeAtMs = Number(parsed[RESULT_FIELD_WAKE_AT_MS]);
  if (parsed[RESULT_FIELD_OK] !== true || !Number.isFinite(wakeAtMs)) return null;
  const seconds = Number(parsed[RESULT_FIELD_SECONDS]);
  return {
    workerId: nonEmptyString(parsed[RESULT_FIELD_WORKER_ID]),
    seconds: Number.isFinite(seconds) ? seconds : 0,
    reason: nonEmptyString(parsed[RESULT_FIELD_REASON]),
    wakeAtMs,
  };
}

const awaitingReceipt = (output: string | undefined, turnEnded: boolean) => !output && !turnEnded;

/** sleep 调用的回执可解析、或还在等回执（本轮未结束）时走单行状态；其余交回通用工具卡。 */
export function isSleepLineCall(
  call: { toolName: string; output?: string },
  turnEnded: boolean,
): boolean {
  if (call.toolName !== OUTPUT_TOOL_SLEEP) return false;
  return parseSleepOutput(call.output) !== null || awaitingReceipt(call.output, turnEnded);
}

/** 这次 sleep 的 worker_id：回执里有就用回执的，否则用 tool_call_id。 */
export function sleepWorkerId(output: string | undefined, toolCallId: string): string {
  const parsed = parseSleepOutput(output);
  return (parsed && "workerId" in parsed && parsed.workerId) || toolCallId;
}

/** 本对话已加载的段里有没有这个 sleep 的唤醒送达记录（系统轮正文里的 `worker_id: <id>` 行）。 */
export function hasWakeRecord(segments: readonly ChatSegment[] | undefined, workerId: string) {
  return Boolean(segments?.some((seg) => wakeWorkerIds(seg).includes(workerId)));
}

/** 一段里出现的唤醒 worker_id：用户段正文中首行之后、整行是 `worker_id: <id>` 的行。 */
export function wakeWorkerIds(segment: ChatSegment): string[] {
  const marker = `\n${WAKE_WORKER_ID_PREFIX}`;
  if (segment.role !== "user" || !segment.content.includes(marker)) return [];
  return segment.content
    .split("\n")
    .slice(1)
    .filter((line) => line.startsWith(WAKE_WORKER_ID_PREFIX))
    .map((line) => line.slice(WAKE_WORKER_ID_PREFIX.length));
}

export function resolveSleepLine(input: SleepLineInput): SleepLineState | null {
  const parsed = parseSleepOutput(input.output);
  if (!parsed) return awaitingReceipt(input.output, input.turnEnded) ? { phase: "pending" } : null;
  if ("error" in parsed) return { phase: "failed", message: parsed.error };
  const workerId = parsed.workerId || input.toolCallId;
  const due = input.now >= parsed.wakeAtMs;
  const byTime = { phase: due ? "woke" : "waiting", receipt: parsed } as const;
  if (!input.threadId) return byTime;
  const running = input.thread?.running.some(
    (job) => job.kind === SLEEP_JOB_KIND && job.worker_id === workerId,
  );
  if (running) return byTime;
  if (input.woken.includes(workerId) || input.delivered) return { phase: "woke", receipt: parsed };
  return input.polled ? { phase: "stopped", receipt: parsed } : byTime;
}

const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;
const CLOCK_DIGITS = 2;

/** 倒计时 mm:ss（60 分钟以内一律分秒，3600 秒是 60:00）；不足 1 秒向上取整，不出现负数。 */
export function countdownText(wakeAtMs: number, now: number): string {
  const left = Math.max(0, Math.ceil((wakeAtMs - now) / MS_PER_SECOND));
  const pad = (value: number) => String(value).padStart(CLOCK_DIGITS, "0");
  return `${pad(Math.floor(left / SECONDS_PER_MINUTE))}:${pad(left % SECONDS_PER_MINUTE)}`;
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** 预定时长：整小时 / 整分钟 / 不足一分钟 / 分秒。 */
export function sleepDurationText(t: Translate, seconds: number): string {
  if (seconds >= SECONDS_PER_HOUR && seconds % SECONDS_PER_HOUR === 0) {
    return t("status.sleepDurationHours", { count: seconds / SECONDS_PER_HOUR });
  }
  const minutes = Math.floor(seconds / SECONDS_PER_MINUTE);
  const rest = seconds % SECONDS_PER_MINUTE;
  if (minutes === 0) return t("status.sleepDurationSeconds", { count: rest });
  if (rest === 0) return t("status.sleepDurationMinutes", { count: minutes });
  return t("status.sleepDurationMinutesSeconds", { minutes, seconds: rest });
}
