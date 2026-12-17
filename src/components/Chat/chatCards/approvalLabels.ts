import { useTranslation } from "react-i18next";
import type { DecisionKind } from "../../../features/chat/decision-card";
import { useToolLabel } from "../../../entities/tool-label";
import { getToolDisplay } from "./toolDisplay";
import { actionNameOf, type ApprovalCardInput } from "./approvalInput";

/**
 * 「本轮都允许⟨类别⟩」里那个类别的措辞。键是 sidecar 的 `session_approval_key`；
 * 认不出的类别回落到工具展示名，宁可说得笼统也不能让按钮含糊其辞——按钮不点名
 * 类别正是"点了本轮不再询问却还被反复打断"的根源。
 */
const SCOPE_LABEL_KEYS: Record<string, string> = {
  file_edit: "permission.scope.fileEdit",
  shell_execute: "permission.scope.shell",
  terminal: "permission.scope.shell",
  skill: "permission.scope.skill",
  skill_install: "permission.scope.skillInstall",
  plugin_workspace: "permission.scope.pluginWorkspace",
  plugin_worker: "permission.scope.pluginWorker",
};

export type ApprovalLabels = {
  /** 卡头摘要：Agent 给的动作名 › 工具的译名 › 工具原名。 */
  displayLabel: string;
  /** 落到工具原名时用等宽字。 */
  displayLabelClass: string;
  /** 「本轮都允许⟨类别⟩」的类别措辞。 */
  scopeLabel: string;
};

/** 通用卡、过期卡、结局行共用的卡头文字；图标走注册表的 `approvalIcon`。 */
export function useApprovalLabels({ toolName, toolInput, sessionKey }: ApprovalCardInput) {
  const { t } = useTranslation("chat");
  const labelOf = useToolLabel();
  const { label: rawLabel } = getToolDisplay(toolName);
  const translatedLabel = labelOf(
    toolName,
    typeof toolInput.action === "string" ? toolInput.action : "",
  );
  const label = translatedLabel || rawLabel;
  const actionName = actionNameOf(toolInput);
  // 未归类的工具其 session_key 就是工具名，所以 sessionKey 缺失时按工具名再查一次
  // 仍能命中；两者都认不出才退回工具展示名。
  const scopeLabelKey = SCOPE_LABEL_KEYS[sessionKey || ""] ?? SCOPE_LABEL_KEYS[toolName];
  return {
    displayLabel: actionName || label,
    displayLabelClass: actionName || translatedLabel ? "" : "font-mono",
    scopeLabel: scopeLabelKey ? t(scopeLabelKey) : label,
  } satisfies ApprovalLabels;
}

/**
 * 卡头 / 结局行 / 过期卡的摘要：取注册表给的对象（路径、记忆标题、文档名……），
 * 与提醒条同一句；注册表只给得出工具原名时改用工具译名（`displayLabel`）。
 */
export function approvalSubject(
  entry: DecisionKind<ApprovalCardInput>,
  input: ApprovalCardInput,
  labels: ApprovalLabels,
): { text: string; className: string } {
  const subject = entry.summary(input);
  return subject && subject !== input.toolName
    ? { text: subject, className: "" }
    : { text: labels.displayLabel, className: labels.displayLabelClass };
}
