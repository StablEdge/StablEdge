/**
 * `ask_user_question` 事件里专用卡的附加字段（按 `input_kind` 拆出），由 `streamMisc`
 * 的 `handleAskUserQuestion` 在拼好通用题面后调用。普通提问不带 input_kind，什么都不加。
 */
import type { UserQuestionSpec } from "../../entities/chat/types";
import { parseExtDecideConfirm } from "../../entities/chat/extDecideConfirmKind";
import { isSecretEnvKind } from "../../entities/chat/secretInputKinds";
import { INPUT_KIND_SHARE_CONFIRM, parseShareConfirm } from "../../entities/chat/shareConfirmKind";
import {
  INPUT_KIND_TASK_ACTION_CONFIRM,
  parseTaskActionConfirm,
} from "../../entities/chat/taskActionConfirmKind";
import {
  INPUT_KIND_TASK_DISPATCH_CONFIRM,
  parseTaskDispatchConfirm,
} from "../../entities/chat/taskDispatchConfirmKind";

export function applyInputKindFields(spec: UserQuestionSpec, item: Record<string, unknown>): void {
  if (item.input_kind === "credential") {
    spec.inputKind = "credential";
    spec.domain = String(item.domain ?? "");
  }
  // Q314 插件接入卡：插件身份与「去设置授权」分支由宿主 check 路由判定后随卡下发。
  if (item.input_kind === "plugin_activation") {
    spec.inputKind = "plugin_activation";
    spec.pluginId = String(item.plugin_id ?? "");
    spec.pluginName = String(item.plugin_name ?? "");
    spec.grantRequired = Boolean(item.grant_required);
    if (item.thread_id) spec.threadId = String(item.thread_id);
  }
  // 密钥卡只回确认标记；SSH 主机授权卡另带 profile_id / host（只用于授权与展示）。
  if (isSecretEnvKind(item.input_kind)) {
    const strings = (value: unknown) => (Array.isArray(value) ? value.map(String) : []);
    spec.inputKind = item.input_kind;
    [spec.names, spec.existing] = [strings(item.names), strings(item.existing)];
    spec.description = String(item.description ?? "");
    spec.group = String(item.group ?? "");
    if (item.thread_id) spec.threadId = String(item.thread_id);
    if (item.profile_id) spec.profileId = String(item.profile_id);
    if (item.host) spec.host = String(item.host);
  }
  // 转发确认卡：sidecar 只认确认标记，普通表单答不了；题面解不出来时卡片只给「取消」。
  if (item.input_kind === INPUT_KIND_SHARE_CONFIRM) {
    spec.inputKind = INPUT_KIND_SHARE_CONFIRM;
    const share = parseShareConfirm(item);
    if (share) spec.shareConfirm = share;
  }
  // 处理同事任务确认卡：同样只认确认标记；题面解不出来时卡片只给「取消」。
  if (item.input_kind === INPUT_KIND_TASK_ACTION_CONFIRM) {
    spec.inputKind = INPUT_KIND_TASK_ACTION_CONFIRM;
    const taskAction = parseTaskActionConfirm(item);
    if (taskAction) spec.taskActionConfirm = taskAction;
    // 处理外部审批（decide_external）同一种 input_kind，题面另解。
    const extDecide = parseExtDecideConfirm(item);
    if (extDecide) spec.extDecideConfirm = extDecide;
  }
  // 派待办给同事确认卡：同样只认确认标记；题面解不出来时卡片只给「取消」。
  if (item.input_kind === INPUT_KIND_TASK_DISPATCH_CONFIRM) {
    spec.inputKind = INPUT_KIND_TASK_DISPATCH_CONFIRM;
    const taskDispatch = parseTaskDispatchConfirm(item);
    if (taskDispatch) spec.taskDispatchConfirm = taskDispatch;
  }
}
