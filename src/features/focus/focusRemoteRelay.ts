/**
 * 远端来话的转接（推回手机的消息见 `focusRemotePush`）。
 *
 * - 宿主只把「认的发送人」的消息转过来（`focus_remote_inbound`），这里先看是不是 `!` 命令
 *   （`!状态`、`!结束专注`、`!确认 <码>`、`!拒绝 <码>`），不是就排进专注对话：对话正忙时
 *   攒着，空下来合成一轮发出去，并回一句「收到」；
 * - 确认码只兑还在等的那张卡：卡已在桌面端处理或超时，码就作废。
 */
import type { TFunction } from "i18next";
import { i18n } from "../../i18n";
import type { FocusRemoteInboundPayload } from "../../generated/commands";
import { logger } from "../../platform/log";
import { useChatStore } from "../../stores/chatStore";
import { parseRemoteCommand, remoteTitle, senderLabel } from "./focusRemote";
import { pushToRemote as reply } from "./focusRemotePush";
import { useFocusRemoteStore } from "./focusRemoteStore";
import { fileHitSummary, fileLabel } from "./focusFiles";
import { useFocusFileStore } from "./focusFileStore";
import { focusThreadBusy, focusThreadOf, sendFocusTurn } from "./focusSend";
import { useFocusStore } from "./focusStore";
import { terminalLabel, triggerSummary } from "./focusTerminals";
import { useFocusTerminalStore } from "./focusTerminalStore";
import { candidateLabel } from "./useCandidateLabel";

const queues = new Map<string, string[]>();
const sending = new Set<string>();

const chatT = (): TFunction => i18n.getFixedT(null, "chat");

const clock = (at: number): string => {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

export function statusText(threadKey: string, t: TFunction, now = Date.now()): string {
  const session = useFocusStore.getState().sessionByThread[threadKey];
  if (!session) return t("focus.remote.status.idle");
  const lines = [
    t("focus.remote.status.head", {
      minutes: Math.max(0, Math.floor((now - session.startedAt) / 60_000)),
    }),
  ];
  for (const watch of session.watches) {
    const state = watch.stopped
      ? t("focus.remote.status.stopped")
      : watch.lastChangeAt
        ? t("focus.remote.status.changedAt", { time: clock(watch.lastChangeAt) })
        : t("focus.remote.status.ok");
    lines.push(t("focus.remote.status.line", { name: candidateLabel(watch.candidate, t), state }));
  }
  for (const watch of useFocusTerminalStore.getState().byThread[threadKey]?.watches ?? []) {
    const state = watch.stopped
      ? t("focus.remote.status.stopped")
      : watch.lastTrigger && watch.lastTriggerAt
        ? t("focus.remote.status.hitAt", {
            reason: triggerSummary(watch.lastTrigger, t),
            time: clock(watch.lastTriggerAt),
          })
        : t("focus.remote.status.ok");
    lines.push(t("focus.remote.status.line", { name: terminalLabel(watch.target, t), state }));
  }
  for (const watch of useFocusFileStore.getState().byThread[threadKey] ?? []) {
    const degraded = watch.status && watch.status.state !== "live" ? watch.status.state : null;
    const state = watch.stopped
      ? t("focus.remote.status.stopped")
      : degraded
        ? t(`focus.file.state.${degraded}`)
        : watch.lastHit
          ? t("focus.remote.status.hitAt", {
              reason: fileHitSummary(watch.lastHit, t),
              time: clock(watch.lastHit.at),
            })
          : t("focus.remote.status.ok");
    lines.push(t("focus.remote.status.line", { name: fileLabel(watch.target, t), state }));
  }
  const pending = (useFocusRemoteStore.getState().byThread[threadKey]?.confirms ?? []).filter(
    (c) => c.expiresAt > now,
  ).length;
  if (pending > 0) lines.push(t("focus.remote.status.pending", { count: pending }));
  return lines.join("\n");
}

function approvalPending(threadKey: string, approvalId: string): boolean {
  const tid = focusThreadOf(threadKey);
  if (!tid) return false;
  return (useChatStore.getState().segmentsByThread[tid] ?? []).some(
    (s) =>
      s.segType === "tool_permission" &&
      s.metadata?.approvalId === approvalId &&
      s.metadata?.status === "pending",
  );
}

function answerConfirm(threadKey: string, code: string, approved: boolean, t: TFunction): void {
  const hit = code ? useFocusRemoteStore.getState().redeem(threadKey, code) : null;
  if (!hit || !approvalPending(threadKey, hit.approvalId)) {
    reply(threadKey, t("focus.remote.codeInvalid"));
    return;
  }
  void useChatStore
    .getState()
    .submitToolApproval(
      hit.approvalId,
      approved,
      hit.toolName,
      "once",
      focusThreadOf(threadKey) ?? undefined,
    );
  reply(threadKey, t(approved ? "focus.remote.confirmed" : "focus.remote.rejected"));
}

function flushQueue(threadKey: string): void {
  const queued = queues.get(threadKey);
  if (!queued?.length || sending.has(threadKey) || focusThreadBusy(threadKey)) return;
  if (!useFocusStore.getState().sessionByThread[threadKey]) {
    queues.delete(threadKey);
    return;
  }
  queues.delete(threadKey);
  sending.add(threadKey);
  void sendFocusTurn(threadKey, queued.join("\n\n"))
    .catch((error) => logger.warn("focus remote turn failed:", error))
    .finally(() => {
      sending.delete(threadKey);
      flushQueue(threadKey);
    });
}

/** `focus_remote_inbound`：不是本窗口绑的会话直接忽略。 */
export function handleRemoteInbound(payload: FocusRemoteInboundPayload): void {
  const threadKey = payload.thread_key;
  const session = useFocusRemoteStore.getState().byThread[threadKey];
  if (!session) return;
  const t = chatT();
  const command = parseRemoteCommand(payload.text);
  if (command) {
    switch (command.kind) {
      case "status":
        reply(threadKey, statusText(threadKey, t));
        return;
      case "stop":
        void useFocusRemoteStore
          .getState()
          .send(threadKey, t("focus.remote.stopped"))
          .finally(() => void useFocusStore.getState().stop(threadKey));
        return;
      case "confirm":
      case "reject":
        answerConfirm(threadKey, command.code, command.kind === "confirm", t);
        return;
      default:
        reply(threadKey, t("focus.remote.help"));
        return;
    }
  }
  const sender = senderLabel({ id: payload.sender_id, name: payload.sender_name ?? undefined });
  const parts = [
    payload.text.trim(),
    payload.attachments > 0
      ? t("focus.remote.attachmentsDropped", { count: payload.attachments })
      : "",
  ].filter(Boolean);
  if (parts.length === 0) return;
  const content = t("focus.remote.inbound", {
    source: `${remoteTitle(session.config, t)} · ${sender}`,
    text: parts.join("\n"),
  });
  queues.set(threadKey, [...(queues.get(threadKey) ?? []), content]);
  if (focusThreadBusy(threadKey) || sending.has(threadKey)) {
    reply(threadKey, t("focus.remote.queued"));
  }
  flushQueue(threadKey);
}

/** AppShell 挂一次：对话空下来时把攒着的远端来话发出去。返回卸载函数。 */
export function installFocusRemoteRelay(): () => void {
  let previous = useChatStore.getState().streamingByThread;
  const unsubscribe = useChatStore.subscribe((state) => {
    if (state.streamingByThread === previous && queues.size === 0) return;
    previous = state.streamingByThread;
    for (const key of [...queues.keys()]) flushQueue(key);
  });
  return () => {
    unsubscribe();
    queues.clear();
  };
}

/** 测试用。 */
export function resetFocusRemoteRelay(): void {
  queues.clear();
  sending.clear();
}
