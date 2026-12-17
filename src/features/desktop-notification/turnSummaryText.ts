/**
 * 一轮结束合成通知的文案：从 chat 语言包取，取不到时用英文兜底。
 */
import { i18n } from "../../i18n";
import { TURN_TITLE_KEY } from "./turnSummaryTitle";

/** i18n 未就绪（启动早期 / 单测）时的英文兜底；有单测按这里的字面断言，改字要一起改。 */
const FALLBACK: Record<string, string> = {
  [TURN_TITLE_KEY.replied]: "Replied",
  [TURN_TITLE_KEY.completed]: "Task completed",
  [TURN_TITLE_KEY.pending]: "Waiting for your confirmation",
  "notify.turnCompleted.body": "The Agent has replied. Click to view.",
  "notify.turnSummary.artifacts.single": "1 artifact",
  "notify.turnSummary.artifacts.multiple": "{{count}} artifacts",
  "notify.turnSummary.pending.single": "1 item to confirm",
  "notify.turnSummary.pending.multiple": "{{count}} items to confirm",
  "notify.turnSummary.separator": ", ",
};

export function turnSummaryText(key: string, options: { count?: number } = {}): string {
  const translated = i18n.t(key, { ns: "chat", ...options });
  if (typeof translated === "string" && translated && translated !== key) return translated;
  return (FALLBACK[key] ?? key).replace("{{count}}", String(options.count ?? ""));
}
