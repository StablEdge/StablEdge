/**
 * 远程投送往手机推的三种消息：每轮结论、终端报错提醒、高危命令待确认（带一次性确认码）。
 *
 * 由流式处理与自动轮次调用，所以这里不碰 `chatStore`；远端来话的处理在 `focusRemoteRelay`。
 */
import { i18n } from "../../i18n";
import { chartTextForSurface } from "../chat/chart/chartFallbackText";
import { isFocusNoActionReply } from "../../stores/streamHandlers/streamNotifications";
import { approvalCommandText } from "./focusRemote";
import { useFocusRemoteStore } from "./focusRemoteStore";
import { terminalLabel, triggerSummary } from "./focusTerminals";
import type { FocusTerminalWatch } from "./focusTerminalStore";

const ALERT_LINE_MAX_CHARS = 200;

export function pushToRemote(threadKey: string, text: string): void {
  void useFocusRemoteStore.getState().send(threadKey, text);
}

/** 专注对话答完一轮：结论推到手机（「无需处理」不推）；图表块 IM 里画不出来，换成表格。 */
export function relayFocusReply(threadId: string, text: string): void {
  if (!useFocusRemoteStore.getState().byThread[threadId] || isFocusNoActionReply(text)) return;
  pushToRemote(threadId, chartTextForSurface(text.trim(), "remote"));
}

/** 终端 / 日志文件报错攒成一轮发出时，先推一条提醒。`fileLines` 由 `fileAlertLines` 生成。 */
export function relayFocusAlert(
  threadKey: string,
  terminals: FocusTerminalWatch[],
  fileLines: string[] = [],
): void {
  if (!useFocusRemoteStore.getState().byThread[threadKey]) return;
  const t = i18n.getFixedT(null, "chat");
  const lines = terminals.flatMap((w) => {
    if (!w.lastTrigger) return [];
    const head = t("focus.remote.alert", {
      name: terminalLabel(w.target, t),
      reason: triggerSummary(w.lastTrigger, t),
    });
    const line = w.lastTrigger.line.trim().slice(0, ALERT_LINE_MAX_CHARS);
    return [line ? `${head}\n${line}` : head];
  });
  lines.push(...fileLines);
  if (lines.length > 0) pushToRemote(threadKey, lines.join("\n\n"));
}

/** 专注对话里弹了高危命令确认卡：发一个一次性确认码到手机。 */
export function relayFocusApproval(
  threadId: string,
  evt: Record<string, unknown>,
  approvalId: string,
  toolName: string,
  toolInput: Record<string, unknown>,
): void {
  const store = useFocusRemoteStore.getState();
  if (evt.risk_level !== "high" || !approvalId || !store.byThread[threadId]) return;
  const code = store.issueConfirm(threadId, approvalId, toolName);
  pushToRemote(
    threadId,
    i18n.t("focus.remote.confirmPrompt", {
      ns: "chat",
      reason: typeof evt.risk_reason === "string" ? evt.risk_reason : "",
      command: approvalCommandText(toolInput) || toolName,
      code,
    }),
  );
}
