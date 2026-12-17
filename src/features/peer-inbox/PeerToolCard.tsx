/**
 * `conversation` 工具 send / reply / create 的卡片：标题写明发给（回复了）哪条对话、
 * 新建了哪条对话，对话名实时取；失败时标题换成错误码对应的说明。展开仍是通用的入参 / 结果。
 * 请求了插话的 send / reply 在标题后注明实际结果：已插话，或对方没在运行、已改为排队。
 * 跨项目新建时本窗口不开标签，卡片下方给一行「已在项目 X 新建对话 · 前往」，点击跳过去
 * （项目在别的窗口开着时由 `switchThread` 交给那个窗口）。
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ExpandableToolCallCard,
  isFailedToolStatus,
  type ToolCallStatus,
} from "../../components/Chat/chatCards/ToolCallCards";
import {
  TOOL_STATUS_FAILED,
  TOOL_STATUS_INTERRUPTED,
  TOOL_STATUS_NOT_EXECUTED,
  TOOL_STATUS_RUNNING,
} from "../../components/Chat/constants";
import { PEER_STEER_RESULT, PEER_TOOL_ACTION } from "./constants";
import { openPeerThread } from "./peerMessages";
import { usePeerThreadName } from "./usePeerThreadName";
import { summarizePeerTool, type PeerToolSummary } from "./peerToolLabel";

const TITLE_KEY = {
  [PEER_TOOL_ACTION.SEND]: {
    running: "peer.tool.sending",
    done: "peer.tool.sent",
    failed: "peer.tool.sendFailed",
  },
  [PEER_TOOL_ACTION.REPLY]: {
    running: "peer.tool.replying",
    done: "peer.tool.replied",
    failed: "peer.tool.replyFailed",
  },
  [PEER_TOOL_ACTION.CREATE]: {
    running: "peer.tool.creating",
    done: "peer.tool.created",
    failed: "peer.tool.createFailed",
  },
} as const;

function usePeerToolTitle(summary: PeerToolSummary, status: ToolCallStatus): string {
  const { t } = useTranslation("chat");
  const target = usePeerThreadName(summary.targetThreadId || null);
  const keys = TITLE_KEY[summary.action];
  // 新建对话的名字先看模型给的标题：新对话刚建好时 store 里可能还没拉到这个 id。
  const name = summary.title || (summary.targetThreadId ? target.name : t("peer.untitled"));
  // 有名字可写（目标已知，或 create 自带标题）才用带名字的文案；reply 结果未回时没有。
  const named = Boolean(summary.targetThreadId || summary.title);
  if (summary.errorCode !== null || isFailedToolStatus(status)) {
    const reason = summary.knownError
      ? t(`peer.error.${summary.knownError}`)
      : t("peer.error.unknown", { code: summary.errorCode || "-" });
    const head = named ? t(keys.failed, { name }) : t("peer.tool.failed");
    return t("peer.tool.failedWithReason", { head, reason });
  }
  // 中断的调用没有结果，不能写成「已发送」：沿用进行时标题，状态标签另显示「已中断」。
  if (status === TOOL_STATUS_RUNNING || status === TOOL_STATUS_INTERRUPTED) {
    return named ? t(keys.running, { name }) : t("peer.tool.replyingUnknown");
  }
  const done = t(keys.done, { name });
  if (summary.steer === null) return done;
  const delivery =
    summary.steer === PEER_STEER_RESULT.STEERED
      ? t("peer.tool.steered")
      : t("peer.tool.steerFallback");
  return t("peer.tool.withDelivery", { head: done, delivery });
}

export function PeerToolCard({
  icon,
  input,
  output,
  status,
}: {
  icon: ReactNode;
  input: string;
  output?: string;
  status: ToolCallStatus;
}) {
  const summary = summarizePeerTool(input, output);
  if (!summary) return null;
  return <PeerToolCardBody {...{ icon, input, output, status, summary }} />;
}

function PeerToolCardBody({
  icon,
  input,
  output,
  status,
  summary,
}: {
  icon: ReactNode;
  input: string;
  output?: string;
  status: ToolCallStatus;
  summary: PeerToolSummary;
}) {
  const label = usePeerToolTitle(summary, status);
  // 工具结果 `ok:false` 不带 "Error" 前缀，通用状态判定会当成功。
  const effectiveStatus =
    summary.errorCode !== null && status !== TOOL_STATUS_NOT_EXECUTED ? TOOL_STATUS_FAILED : status;
  return (
    <div data-testid="peer-tool-card">
      <ExpandableToolCallCard
        icon={icon}
        label={label}
        input={input}
        output={output}
        status={effectiveStatus}
      />
      {summary.crossProject && summary.targetThreadId && <CreatedElsewhereHint summary={summary} />}
    </div>
  );
}

function CreatedElsewhereHint({ summary }: { summary: PeerToolSummary }) {
  const { t } = useTranslation("chat");
  const text = summary.targetGlobal
    ? t("peer.tool.createdInGlobal")
    : t("peer.tool.createdInProject", { project: summary.workspaceName });
  return (
    <div className="flex items-center gap-2 px-3 pb-1 text-caption text-fg-subtle">
      <span className="min-w-0 truncate">{text}</span>
      <button
        type="button"
        className="shrink-0 text-fg-secondary hover:underline"
        onClick={() => void openPeerThread(summary.targetThreadId)}
      >
        {t("peer.tool.goToCreated")}
      </button>
    </div>
  );
}
