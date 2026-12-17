/**
 * 界面 JS 堆偏高时的兜底提示：写一条告警日志，在左上角提醒栈里提示「建议重新加载」。
 * 只提示、不打断，点提醒才重新加载；什么时候提示由心跳决定（见 `rendererHeartbeat.ts`）。
 */
import { tNs } from "../../../i18n/t";
import { logger } from "../../../platform/log";
import { useSystemReminderStore } from "../../system-reminders/systemReminderStore";
import type { HeapReading } from "./rendererHeartbeat";

export const HIGH_HEAP_REMINDER_ID = "renderer-high-heap";
const I18N_NS = "shell";
const I18N_TITLE = "rendererHealth.highHeap.title";
const I18N_MESSAGE = "rendererHealth.highHeap.message";
const GB = 1024 * 1024 * 1024;

function formatGb(bytes: number): string {
  return (bytes / GB).toFixed(1);
}

export function showHighHeapReminder(
  heap: HeapReading,
  reload: () => void = () => window.location.reload(),
): void {
  logger.warn("[renderer-health] JS 堆偏高，已提示重新加载", {
    usedMb: Math.round(heap.usedBytes / (1024 * 1024)),
    limitMb: Math.round(heap.limitBytes / (1024 * 1024)),
  });
  useSystemReminderStore.getState().upsert({
    id: HIGH_HEAP_REMINDER_ID,
    tone: "warning",
    title: tNs(I18N_NS, I18N_TITLE),
    message: tNs(I18N_NS, I18N_MESSAGE, { used: formatGb(heap.usedBytes) }),
    action: reload,
  });
}
