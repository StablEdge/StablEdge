/**
 * `sleep` 定时唤醒在提示条与工具卡上的一行：「将在 HH:MM 唤醒：<原因>」。
 * 唤醒时刻来自 sidecar：登记的 `shell_id` / 工具回执的 `wake_at_ms`（epoch 毫秒）。
 */
export const SLEEP_WAKE_AT_KEY = "worker.bg.sleepWakeAt";

type Translate = (key: string, options?: Record<string, unknown>) => string;

const CLOCK_DIGITS = 2;
const pad = (value: number) => String(value).padStart(CLOCK_DIGITS, "0");

/** 本地时间 HH:MM；不是有效时刻时返回空串。 */
export function wakeClock(epochMs: number): string {
  if (!Number.isFinite(epochMs) || epochMs <= 0) return "";
  const at = new Date(epochMs);
  return `${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/** 提示条 / 工具卡上的文案；拿不到唤醒时刻时只显示原因。 */
export function sleepWakeLabel(t: Translate, epochMs: number, reason: string): string {
  const time = wakeClock(epochMs);
  return time ? t(SLEEP_WAKE_AT_KEY, { time, reason }) : reason;
}
