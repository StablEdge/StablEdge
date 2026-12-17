/**
 * notify 节点 runner：系统桌面通知（设计 §11）。
 *
 * 经 `platform/notification.ts` 统一封装（权限申请 / 失败降级都在封装
 * 内）。通知是 best-effort 辅助通道：未授权 / 发送失败只记日志，**不**
 * 让任务链失败。body 支持上游 `input` 端口文本兜底（如 agent 摘要）。
 */
import type { Node } from "@xyflow/react";
import type { WorkflowNodeData } from "../../../types/workflow";
import { tTasks } from "../../../i18n/t";
import { DESKTOP_NOTIFY_KIND, sendDesktopNotification } from "../../../platform/notification";
import { resolveConfigString } from "../../flow/engine/inputResolver";
import { NOTIFY_TOPIC } from "../../os-notify/osNotifyConstants";
import type { ExecContext } from "../../flow/engine/types";
import type { NotifyRunnerConfig } from "../nodeConfigTypes";

export async function execNotify(
  node: Node<WorkflowNodeData>,
  inputs: Record<string, unknown>,
  ctx: ExecContext,
): Promise<Record<string, unknown>> {
  const cfg = node.data.config as NotifyRunnerConfig;
  const title = resolveConfigString(cfg.title ?? "", ctx.outputs).trim() || tTasks("title");
  const inputText = typeof inputs.input === "string" ? inputs.input : "";
  const body = resolveConfigString(cfg.body ?? "", ctx.outputs).trim() || inputText;

  const sent = await sendDesktopNotification(title, body, undefined, {
    kind: DESKTOP_NOTIFY_KIND.INFO,
    topic: NOTIFY_TOPIC.TASK,
  });
  ctx.log(
    node.id,
    sent ? "info" : "warn",
    tTasks(sent ? "runner.notifySent" : "runner.notifyBlocked"),
  );
  return { trigger: true };
}
