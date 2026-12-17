/**
 * 子代理卡片上的对话状态（方案 §2.5「界面」）：在等主 Agent 回答时露出问题，
 * 交付后实例还在时提示可以追问 / 在标签页里继续聊。
 *
 * 「可追问」看的是本次会话里 worker_* 事件维护的标签状态（`subagentTabs`，不落库），
 * 不看卡片上落库的 phase：应用重启后空闲实例已不在，卡片却还记着 idle。
 * 同理，落库的 waiting 只有本次运行里真的在等时才显示问题，否则（重启过）标「已中断」（方案 5e）。
 */
import { useTranslation } from "react-i18next";
import { subagentThreadId, type WorkerInfo } from "../../entities/chat/types";
import { StatusTag } from "../../shared/ui/StatusTag";
import { useChatStore } from "../../stores/chatStore";
import { isWaitingThisSession } from "./sessionWaiting";

function useLiveIdle(worker: WorkerInfo): boolean {
  const threadId = worker.instanceThreadId || subagentThreadId(worker.id);
  return useChatStore((state) => {
    const tab = state.subagentTabs[threadId];
    return tab?.workerId === worker.id && tab.phase === "idle";
  });
}

export function WorkerDialogBadge({ worker }: { worker: WorkerInfo }) {
  const { t } = useTranslation("chat");
  const liveIdle = useLiveIdle(worker);
  if (worker.status === "running" && worker.phase === "waiting" && worker.question) {
    if (!isWaitingThisSession(worker.id)) {
      return (
        <span data-testid="subtask-interrupted" className="inline-flex shrink-0">
          <StatusTag tone="off" title={t("worker.dialog.interruptedTitle")}>
            {t("worker.dialog.interrupted")}
          </StatusTag>
        </span>
      );
    }
    return (
      <span
        data-testid="subtask-waiting"
        className="inline-flex min-w-0 shrink items-center gap-1.5"
      >
        <StatusTag tone="wait" title={worker.question.question}>
          {t("worker.dialog.waitingMain")}
        </StatusTag>
        <span className="min-w-0 truncate text-micro" title={worker.question.question}>
          {worker.question.question}
        </span>
      </span>
    );
  }
  if (worker.status === "done" && liveIdle && (worker.dialog || worker.interactive)) {
    return (
      <span data-testid="subtask-idle" className="inline-flex shrink-0">
        <StatusTag tone="off" title={t("worker.dialog.idleTitle")}>
          {t("worker.dialog.idle")}
        </StatusTag>
      </span>
    );
  }
  return null;
}
