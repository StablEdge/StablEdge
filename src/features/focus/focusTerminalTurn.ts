/**
 * 专注轮次里终端那一段：每个命中的终端一节，写明哪个终端、命中了什么，附最近几行输出
 * （宿主已脱敏）。取不到输出时只留标题。
 */
import type { TFunction } from "i18next";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { TERMINAL_EXCERPT_LINES, terminalLabel, triggerSummary } from "./focusTerminals";
import type { FocusTerminalWatch } from "./focusTerminalStore";

/** 输出里本身有 ``` 时换一种围栏，免得把代码块提前截断。 */
export function fenced(text: string): string {
  const fence = text.includes("```") ? "~~~~" : "```";
  return `${fence}text\n${text}\n${fence}`;
}

async function excerptOf(shellId: string): Promise<string> {
  try {
    return await invokeCmd(CMD.FOCUS_TERMINAL_EXCERPT, {
      shellId,
      maxLines: TERMINAL_EXCERPT_LINES,
    });
  } catch (error) {
    logger.warn("focus terminal excerpt failed:", error);
    return "";
  }
}

export async function terminalTurnSections(
  watches: FocusTerminalWatch[],
  t: TFunction,
): Promise<string[]> {
  return Promise.all(
    watches.map(async (watch) => {
      const head = t("focus.auto.terminal", {
        name: terminalLabel(watch.target, t),
        reason: watch.lastTrigger ? triggerSummary(watch.lastTrigger, t) : "",
      });
      const excerpt = (await excerptOf(watch.target.shellId)).trim();
      return excerpt ? `${head}\n${fenced(excerpt)}` : head;
    }),
  );
}
