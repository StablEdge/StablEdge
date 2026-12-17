/**
 * 手机上「拒绝回答」提问（docs/手机随行配对方案.md §6.3 `need.resolve decision="decline"`），纯函数。
 *
 * 每题按自己的 inputKind 拼答案：密钥类与电脑卡片的「暂不提供」逐字一致
 * （AskCredentialCard 回 `credential_declined` + 空 free_text；AskSecretEnvCard / AskTokenGrantCard
 * 回 `secret_env_declined`），电脑上的卡片因此显示成同样的「已拒绝」状态；普通提问不选选项、
 * free_text 是一句说明，桌面提问卡会原样显示这句话，Agent 也知道是用户在手机上拒绝的。
 */
// 与 AskCredentialCard.CREDENTIAL_DECLINED / AskSecretEnvCard.SECRET_ENV_DECLINED（及 sidecar
// ask_user_tool 的同名常量）逐字一致；不直接 import 卡片组件，免得把渲染层拖进桥。
import { isSecretEnvKind } from "../../entities/chat/secretInputKinds";
import {
  INPUT_KIND_SHARE_CONFIRM,
  SHARE_CONFIRM_MARKER,
} from "../../entities/chat/shareConfirmKind";
import {
  INPUT_KIND_TASK_ACTION_CONFIRM,
  TASK_ACTION_MARKER,
} from "../../entities/chat/taskActionConfirmKind";
import {
  INPUT_KIND_TASK_DISPATCH_CONFIRM,
  TASK_DISPATCH_MARKER,
} from "../../entities/chat/taskDispatchConfirmKind";

export const CREDENTIAL_DECLINED = "credential_declined";
export const SECRET_ENV_DECLINED = "secret_env_declined";
/** Q314 接入卡：手机上拒绝 = 暂不接入（与 AskPluginActivationCard.PLUGIN_DECLINED 逐字一致）。 */
export const PLUGIN_DECLINED = "plugin_declined";

export const PHONE_DECLINE_TEXT =
  "（用户正在用手机，在手机上拒绝回答这个问题。请不要等这一项的答案，按现有信息继续，或换一种不需要它的做法。）";

type DeclineAnswer = { question_id: string; selected: string[]; free_text: string };

function declineOne(questionId: string, inputKind: string): DeclineAnswer {
  if (inputKind === "credential") {
    return { question_id: questionId, selected: [CREDENTIAL_DECLINED], free_text: "" };
  }
  if (isSecretEnvKind(inputKind)) {
    return { question_id: questionId, selected: [SECRET_ENV_DECLINED], free_text: "" };
  }
  if (inputKind === "plugin_activation") {
    return { question_id: questionId, selected: [PLUGIN_DECLINED], free_text: "" };
  }
  // 转发确认卡：sidecar 只认确认标记，手机上拒绝 = 取消转发。
  if (inputKind === INPUT_KIND_SHARE_CONFIRM) {
    return { question_id: questionId, selected: [SHARE_CONFIRM_MARKER.CANCELLED], free_text: "" };
  }
  // 处理同事任务确认卡：手机上拒绝 = 取消，什么都不执行。
  if (inputKind === INPUT_KIND_TASK_ACTION_CONFIRM) {
    return { question_id: questionId, selected: [TASK_ACTION_MARKER.CANCELLED], free_text: "" };
  }
  // 派待办给同事确认卡：手机上拒绝 = 取消，什么都不派。
  if (inputKind === INPUT_KIND_TASK_DISPATCH_CONFIRM) {
    return { question_id: questionId, selected: [TASK_DISPATCH_MARKER.CANCELLED], free_text: "" };
  }
  return { question_id: questionId, selected: [], free_text: PHONE_DECLINE_TEXT };
}

/** 提问段 metadata → 拒绝答案的 JSON（题号规则与 snapshot.ts `questionsOf` 一致）。 */
export function declinePayload(metadata: Record<string, unknown>): string {
  const raw = Array.isArray(metadata.questions) ? metadata.questions : [];
  const answers: DeclineAnswer[] = [];
  raw.forEach((item: unknown, index) => {
    if (!item || typeof item !== "object") return;
    const spec = item as Record<string, unknown>;
    const id = typeof spec.id === "string" && spec.id ? spec.id : `q${index + 1}`;
    answers.push(declineOne(id, typeof spec.inputKind === "string" ? spec.inputKind : ""));
  });
  if (answers.length === 0) answers.push(declineOne("q1", ""));
  return JSON.stringify({ answers });
}
