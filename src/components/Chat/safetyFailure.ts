import { useSystemReminderStore } from "../../features/system-reminders";
import { SAFETY_FAILURE_DISMISS_MS } from "../../features/thread-safety/constants";

/** 写入失败的应用内提示（镜像不变，由用户重试）。 */
export function reportSafetyFailure(id: string, message: string): void {
  useSystemReminderStore.getState().upsert({
    id,
    tone: "warning",
    title: message,
    message: "",
    autoDismissMs: SAFETY_FAILURE_DISMISS_MS,
  });
}
