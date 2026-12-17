import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Bot,
  Loader2,
  ChevronDown,
  ChevronRight,
  MessageSquarePlus,
  Square,
} from "../../../shared/ui/icons";
import {
  SUBAGENT_TIER_DEFAULT,
  type SubagentTier,
  type WorkerGroupData,
  type WorkerInfo,
} from "../../../entities/chat/types";
import { useChatStore } from "../../../stores/chatStore";
import { canPromoteSubagent } from "../../../stores/chatActions/subagentPromoteAction";
import { openSubAgentTab } from "../../../stores/subAgentTabActions";
import { TOOL_ICON_SIZE_SMALL } from "../constants";
import { StatusTag, type StatusTagTone } from "../../../shared/ui/StatusTag";
import { Collapse } from "../../../shared/ui/Collapse";
import { ActivityShimmer } from "../../../shared/ui/ActivityShimmer";
import { TOOL_ACTIVITY_GROUP_CLASS } from "../../../features/chat/tool-activity/constants";
import { WorkerDialogBadge } from "../../../features/subagent-dialog/WorkerDialogBadge";
import { WorkerBranchActions } from "../../../features/subagent-branches/WorkerBranchActions";
import { useSubagentStop } from "../../../features/background-subagents/useSubagentStop";

const CONCLUSION_PREVIEW_CHARS = 600;
/** 行内小按钮（中止 / 转为对话）的图标尺寸。 */
const WORKER_ACTION_ICON_SIZE = 10;
const WORKER_ACTION_BUTTON_CLASS =
  "inline-flex shrink-0 items-center gap-1 rounded-chat-tag px-1.5 py-0.5 text-micro transition-colors enabled:hover:bg-chat-hover disabled:cursor-default";

const WORKER_STATUS_TAG: Record<WorkerInfo["status"], { tone: StatusTagTone; labelKey: string }> = {
  pending: { tone: "wait", labelKey: "tool.status.queued" },
  running: { tone: "run", labelKey: "worker.running" },
  done: { tone: "ok", labelKey: "tool.status.done" },
  error: { tone: "bad", labelKey: "tool.status.failed" },
  cancelled: { tone: "off", labelKey: "worker.cancelled" },
};

/** 非默认模型档位在卡片上的标注；默认档不标。 */
const WORKER_TIER_LABEL_KEY: Record<SubagentTier, string> = {
  fast: "worker.tier.fast",
  standard: "worker.tier.standard",
  deep: "worker.tier.deep",
};

/** 子代理自己的清单只在卡片上露个进度；完整清单在子代理实况页里。 */
function WorkerTodoSummary({ worker }: { worker: WorkerInfo }) {
  const { t } = useTranslation("chat");
  const todos = worker.todos ?? [];
  if (todos.length === 0) return null;
  const done = todos.filter((todo) => todo.status === "completed").length;
  const current =
    worker.status === "running" ? todos.find((todo) => todo.status === "in_progress") : undefined;
  return (
    <span
      data-testid="subtask-todo-summary"
      className="min-w-0 shrink truncate text-micro"
      title={current?.activeForm}
    >
      {t("worker.todoProgress", { done, total: todos.length })}
      {current ? ` · ${current.activeForm}` : ""}
    </span>
  );
}

/**
 * 单个子任务：无框的一行（状态 · 子任务 · 标题 · 模型 · 中止 · 展开），结论展开在
 * 左侧竖线下。点标题打开子代理实况标签；「中止」只停这一个子任务，主对话继续；
 * 跑完后「转为对话」把这条执行线复制成正式对话接着聊。
 */
function WorkerRow({ worker, turnId }: { worker: WorkerInfo; turnId: string | null }) {
  const { t } = useTranslation("chat");
  const [expanded, setExpanded] = useState(false);
  const [promoting, setPromoting] = useState(false);
  const running = worker.status === "running";
  const { stop, requestStop } = useSubagentStop(worker.parentThreadId, worker.id, running);
  const queued = running && worker.queuePosition !== undefined;
  const preparing = running && !queued && worker.preparing === true;
  const answer = worker.answer ?? "";
  const toggleLabel = expanded ? t("worker.collapseConclusion") : t("worker.expandConclusion");
  const statusTag = WORKER_STATUS_TAG[worker.status];
  // 兜底切换后按实际应答模型显示，和主对话回复底部的模型标签一致。
  const modelLabel = worker.respondedModelKey || worker.modelKey;

  const onPromote = async () => {
    setPromoting(true);
    try {
      await useChatStore.getState().promoteSubagent(worker, turnId);
    } finally {
      setPromoting(false);
    }
  };

  return (
    <div data-testid="subtask-card" className="text-caption">
      <div className="group flex min-w-0 items-center gap-1.5 py-0.5 text-fg-subtle">
        <ActivityShimmer active={running && !queued} className={TOOL_ACTIVITY_GROUP_CLASS}>
          <Bot size={TOOL_ICON_SIZE_SMALL} className="shrink-0 text-fg-subtle" />
          <span className="shrink-0">{t("worker.title")}</span>
        </ActivityShimmer>
        <button
          type="button"
          onClick={() => openSubAgentTab(worker.id, worker.title, worker)}
          className="min-w-0 truncate text-left text-fg-secondary hover:text-fg hover:underline"
          title={t("worker.viewLive")}
        >
          {worker.title}
        </button>
        {modelLabel && (
          <span data-testid="subtask-model" className="max-w-40 shrink-0 truncate text-micro">
            {t("worker.model", { model: modelLabel })}
          </span>
        )}
        {worker.tier && worker.tier !== SUBAGENT_TIER_DEFAULT && (
          <span data-testid="subtask-tier" className="shrink-0 text-micro">
            {t(WORKER_TIER_LABEL_KEY[worker.tier])}
          </span>
        )}
        <WorkerTodoSummary worker={worker} />
        <WorkerDialogBadge worker={worker} />
        {/* 状态与操作靠右：行铺满对话列宽，和其它工具行的尾部对齐。 */}
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {!(running && stop === "stopping") && !queued && !preparing && (
            <StatusTag tone={statusTag.tone}>{t(statusTag.labelKey)}</StatusTag>
          )}
          {/* 建分支 / 非 git 项目拍快照：可能要几十秒，先告诉用户在做什么。 */}
          {stop !== "stopping" && preparing && (
            <span data-testid="subtask-preparing" className="inline-flex shrink-0">
              <StatusTag tone="wait" title={t("worker.preparingTitle")}>
                {t("worker.preparing")}
              </StatusTag>
            </span>
          )}
          {/* 沙箱池满：子代理已派发但还在排队等槽位，照样可以中止。 */}
          {stop !== "stopping" && queued && (
            <span data-testid="subtask-queued" className="inline-flex shrink-0">
              <StatusTag tone="wait" title={t("worker.queuedTitle")}>
                {t("worker.queued", { position: worker.queuePosition })}
              </StatusTag>
            </span>
          )}
          {running && worker.parentThreadId && (
            <button
              type="button"
              data-testid="subtask-stop"
              onClick={() => void requestStop()}
              disabled={stop === "stopping"}
              title={
                stop === "failed"
                  ? t("worker.stopFailed")
                  : stop === "unconfirmed"
                    ? t("worker.stopUnconfirmed")
                    : t("worker.stopTitle")
              }
              className={`${WORKER_ACTION_BUTTON_CLASS} enabled:hover:text-danger ${
                stop === "failed" || stop === "unconfirmed" ? "text-danger" : ""
              }`}
            >
              {stop === "stopping" ? (
                <Loader2 size={WORKER_ACTION_ICON_SIZE} className="animate-spin" />
              ) : (
                <Square size={WORKER_ACTION_ICON_SIZE} className="fill-current" />
              )}
              {stop === "stopping" ? t("worker.stopping") : t("worker.stop")}
            </button>
          )}
          {canPromoteSubagent(worker) && (
            <button
              type="button"
              data-testid="subtask-promote"
              onClick={() => void onPromote()}
              disabled={promoting}
              title={
                worker.contextFork ? t("worker.promoteHintWithContext") : t("worker.promoteHint")
              }
              className={`${WORKER_ACTION_BUTTON_CLASS} opacity-0 transition-[opacity,colors] focus-visible:opacity-100 group-hover:opacity-100 enabled:hover:text-fg-secondary disabled:opacity-100`}
            >
              {promoting ? (
                <Loader2 size={WORKER_ACTION_ICON_SIZE} className="animate-spin" />
              ) : (
                <MessageSquarePlus size={WORKER_ACTION_ICON_SIZE} />
              )}
              {t("worker.promote")}
            </button>
          )}
          {answer && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="shrink-0 rounded-chat-tag p-0.5 transition-colors hover:bg-chat-hover hover:text-fg-secondary"
              title={toggleLabel}
              aria-label={toggleLabel}
              aria-expanded={expanded}
            >
              {expanded ? (
                <ChevronDown size={TOOL_ICON_SIZE_SMALL} />
              ) : (
                <ChevronRight size={TOOL_ICON_SIZE_SMALL} />
              )}
            </button>
          )}
        </span>
      </div>
      {worker.branch && <WorkerBranchActions worker={worker} />}
      <Collapse open={expanded && !!answer}>
        <div className="ml-1.5 max-h-40 overflow-y-auto whitespace-pre-wrap break-words border-l border-chat-divider pl-3 text-fg-muted">
          {answer.length > CONCLUSION_PREVIEW_CHARS
            ? `${answer.slice(0, CONCLUSION_PREVIEW_CHARS)}…`
            : answer}
        </div>
      </Collapse>
    </div>
  );
}

export function WorkerGroupCard({
  data,
  turnId = null,
}: {
  data: WorkerGroupData;
  /** 派出这些子任务的 assistant 回合；带记忆的子执行线转成对话时主对话截到这里。 */
  turnId?: string | null;
}) {
  return (
    <>
      {(data.workers || []).map((worker) => (
        <WorkerRow key={worker.id} worker={worker} turnId={turnId} />
      ))}
    </>
  );
}
