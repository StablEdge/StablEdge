/**
 * `sleep` 工具的单行状态（与「正在编辑 xxx」「正在压缩上下文」同款，不套工具框、不加图标）：
 * 等待中动词流光、后面是 mm:ss 倒计时与原因；到点唤醒 / 已停止等待定格成灰字；设置失败转危险色。
 * 状态判定见 `sleepLineState`，只取决于后台任务 store 与本对话已加载的段，组件只持有当前时刻。
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useBackgroundSubagentStore } from "../../../features/background-subagents/backgroundSubagentStore";
import {
  countdownText,
  resolveSleepLine,
  sleepDurationText,
  sleepWorkerId,
} from "../../../features/background-subagents/sleepLineState";
import { wakeRecordSeen } from "../../../features/background-subagents/sleepWakeRecordCache";
import { sleepWakeLabel, wakeClock } from "../../../features/background-subagents/sleepWake";
import { useChatStore } from "../../../stores/chatStore";
import { ShimmerStatusLine } from "./ShimmerStatusLine";

/** 倒计时刷新间隔。 */
export const SLEEP_TICK_MS = 1000;
const NO_WOKEN: readonly string[] = [];

type SleepStatusLineProps = {
  toolCallId: string;
  output?: string;
  turnEnded?: boolean;
  threadId?: string | null;
};

export function SleepStatusLine({
  toolCallId,
  output,
  turnEnded = false,
  threadId,
}: SleepStatusLineProps) {
  const { t } = useTranslation("chat");
  const threadKey = threadId ?? "";
  const workerId = sleepWorkerId(output, toolCallId);
  const thread = useBackgroundSubagentStore((s) => s.byThread[threadKey]);
  const polled = useBackgroundSubagentStore((s) => Boolean(s.polled[threadKey]));
  const woken = useBackgroundSubagentStore((s) => s.woken[threadKey] ?? NO_WOKEN);
  const [now, setNow] = useState(() => Date.now());
  const input = { output, turnEnded, toolCallId, threadId, thread, polled, woken, now };
  const withoutRecord = resolveSleepLine({ ...input, delivered: false });
  // 只有「否则就是已停止」时（回执可解析、不在 running / woken 里、已轮询过）才查唤醒记录；其余情况不碰段。
  const needsRecord = withoutRecord?.phase === "stopped";
  const delivered = useChatStore((s) =>
    needsRecord ? wakeRecordSeen(threadKey, s.segmentsByThread[threadKey], workerId) : false,
  );
  const line = delivered ? resolveSleepLine({ ...input, delivered }) : withoutRecord;
  const waiting = line?.phase === "waiting";
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setInterval(() => setNow(Date.now()), SLEEP_TICK_MS);
    return () => clearInterval(timer);
  }, [waiting]);

  if (!line) return null;
  if (line.phase === "pending") return <ShimmerStatusLine verb={t("status.sleepWaiting")} />;
  if (line.phase === "failed") {
    return (
      <ShimmerStatusLine
        variant="danger"
        verb={t("status.sleepFailed")}
        name={<span title={line.message}>{line.message}</span>}
      />
    );
  }
  const { reason, wakeAtMs, seconds } = line.receipt;
  const time = wakeClock(wakeAtMs);
  if (line.phase === "waiting") {
    const name = (
      <span title={sleepWakeLabel(t, wakeAtMs, reason)}>
        <span className="tabular-nums text-fg">{countdownText(wakeAtMs, now)}</span>
        {reason ? " " : null}
        {reason ? <span className="text-caption text-fg-subtle">{reason}</span> : null}
      </span>
    );
    return <ShimmerStatusLine verb={t("status.sleepWaiting")} name={name} />;
  }
  if (line.phase === "woke") {
    return (
      <ShimmerStatusLine
        variant="settled"
        verb={t("status.sleepWoke", { duration: sleepDurationText(t, seconds) })}
        name={reason || undefined}
        detail={time ? t("status.sleepWokeAt", { time }) : undefined}
      />
    );
  }
  return (
    <div title={t("status.sleepStoppedHint")}>
      <ShimmerStatusLine
        variant="settled"
        verb={t("status.sleepStopped")}
        name={reason || undefined}
        detail={time ? t("status.sleepPlannedAt", { time }) : undefined}
      />
    </div>
  );
}
