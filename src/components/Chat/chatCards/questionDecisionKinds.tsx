import type { ReactNode } from "react";
import {
  ClipboardCheck,
  KeyRound,
  Puzzle,
  Send,
  Share2,
  ShieldAlert,
  Trash2,
} from "../../../shared/ui/icons";
import type { UserQuestionSpec } from "../../../entities/chat/types";
import {
  INPUT_KIND_SECRET_ENV_REMOTE_GRANT,
  INPUT_KIND_SECRET_ENV_TOKEN_GRANT,
} from "../../../entities/chat/secretInputKinds";
import { INPUT_KIND_SHARE_CONFIRM } from "../../../entities/chat/shareConfirmKind";
import { INPUT_KIND_TASK_ACTION_CONFIRM } from "../../../entities/chat/taskActionConfirmKind";
import { INPUT_KIND_TASK_DISPATCH_CONFIRM } from "../../../entities/chat/taskDispatchConfirmKind";
import { createDecisionRegistry } from "../../../features/chat/decision-card";
import { AskTaskActionConfirmCard } from "../../../features/issues/agent-task-action/AskTaskActionConfirmCard";
import { TEAM_SHARE_VIEWS } from "../../../flavor/teamShareViews";
import { AskCredentialCard } from "./AskCredentialCard";
import { AskPluginActivationCard } from "./AskPluginActivationCard";
import { AskRemoteGrantCard } from "./AskRemoteGrantCard";
import { AskSecretEnvCard } from "./AskSecretEnvCard";
import { AskTokenGrantCard } from "./AskTokenGrantCard";
import type { QuestionCardInput, SpecialCardProps } from "./questionCardTypes";

export type { QuestionCardInput, SpecialCardProps } from "./questionCardTypes";

const NAMES_SEPARATOR = ", ";
const namesOf = ({ spec }: QuestionCardInput) => (spec.names ?? []).join(NAMES_SEPARATOR);
const kindIs =
  (inputKind: string) =>
  ({ spec }: QuestionCardInput) =>
    spec.inputKind === inputKind;

/**
 * 提问家族的专用卡：这些卡只回确认标记，不走普通选项表单。注册顺序即优先级
 * （同一批里出现多种时取第一种）：插件接入 › 账号密码 › 授权 › 密钥录入 / 删除，与原 if 链一致。
 * 普通选项表单不在这里：认不出的都落回 `AskQuestionCard` 的表单。
 */
export const questionDecisionRegistry = createDecisionRegistry<QuestionCardInput>("question");

// Q314 插件接入卡：接入经宿主命令完成，只回确认标记。
questionDecisionRegistry.register({
  kind: "plugin_activation",
  match: kindIs("plugin_activation"),
  icon: Puzzle,
  titleKey: "question.pluginActivation.title",
  summary: ({ spec }) => spec.pluginName || spec.pluginId || "",
  Card: AskPluginActivationCard,
  navigable: true,
  batchable: false,
});
// 账号密码：密码由前端直写保管箱，不进聊天流。
questionDecisionRegistry.register({
  kind: "credential",
  match: kindIs("credential"),
  icon: KeyRound,
  titleKey: "question.credential.title",
  summary: ({ spec }) => spec.domain ?? "",
  Card: AskCredentialCard,
  navigable: true,
  batchable: false,
});
questionDecisionRegistry.register({
  kind: "secret_env_token_grant",
  match: kindIs(INPUT_KIND_SECRET_ENV_TOKEN_GRANT),
  icon: ShieldAlert,
  titleKey: "question.tokenGrant.title",
  summary: namesOf,
  Card: AskTokenGrantCard,
  navigable: true,
  batchable: false,
});
questionDecisionRegistry.register({
  kind: "secret_env_remote_grant",
  match: kindIs(INPUT_KIND_SECRET_ENV_REMOTE_GRANT),
  icon: ShieldAlert,
  titleKey: "question.remoteGrant.title",
  summary: (input) => input.spec.host ?? namesOf(input),
  Card: AskRemoteGrantCard,
  navigable: true,
  batchable: false,
});
// 同事分享的两张卡从登记点取，渲染时才读（登记点与对话卡片成环，模块顶层读会读到未初始化的绑定）。
function ShareConfirmQuestionCard(props: QuestionCardInput) {
  return <TEAM_SHARE_VIEWS.AskShareConfirmCard {...props} />;
}
function TaskDispatchQuestionCard(props: QuestionCardInput) {
  return <TEAM_SHARE_VIEWS.AskTaskDispatchConfirmCard {...props} />;
}

// 转发给同事：Agent 只出卡，发不发、发给谁、发什么由用户在卡上定；只回确认标记和回执。
questionDecisionRegistry.register({
  kind: INPUT_KIND_SHARE_CONFIRM,
  match: kindIs(INPUT_KIND_SHARE_CONFIRM),
  icon: Share2,
  titleKey: "masterSlave.question.mirror.title.share",
  summary: ({ spec }) => (spec.shareConfirm?.recipients ?? []).join(NAMES_SEPARATOR),
  Card: ShareConfirmQuestionCard,
  navigable: true,
  batchable: false,
});
// 授权类已在上面分流，这里只剩录入 / 删除卡。
questionDecisionRegistry.register({
  kind: "secret_env_delete",
  match: kindIs("secret_env_delete"),
  icon: Trash2,
  titleKey: "question.secretEnv.deleteTitle",
  summary: namesOf,
  Card: AskSecretEnvCard,
  navigable: true,
  batchable: false,
});
questionDecisionRegistry.register({
  kind: "secret_env",
  match: kindIs("secret_env"),
  icon: KeyRound,
  titleKey: "question.secretEnv.title",
  summary: namesOf,
  Card: AskSecretEnvCard,
  navigable: true,
  batchable: false,
});
// 处理同事任务：Agent 只出卡，本人点了确认后前端按待办页同一套执行；只回确认标记。
questionDecisionRegistry.register({
  kind: INPUT_KIND_TASK_ACTION_CONFIRM,
  match: kindIs(INPUT_KIND_TASK_ACTION_CONFIRM),
  icon: ClipboardCheck,
  titleKey: "masterSlave.question.mirror.title.taskAction",
  summary: ({ spec }) => spec.taskActionConfirm?.title ?? spec.extDecideConfirm?.title ?? "",
  Card: AskTaskActionConfirmCard,
  navigable: true,
  batchable: false,
});
// 派待办给同事：Agent 只出卡，派不派、派给谁由本人在卡上定；只回确认标记和逐人回执。
questionDecisionRegistry.register({
  kind: INPUT_KIND_TASK_DISPATCH_CONFIRM,
  match: kindIs(INPUT_KIND_TASK_DISPATCH_CONFIRM),
  icon: Send,
  titleKey: "masterSlave.question.mirror.title.taskDispatch",
  summary: ({ spec }) => spec.taskDispatchConfirm?.title ?? "",
  Card: TaskDispatchQuestionCard,
  navigable: true,
  batchable: false,
});

/** 按 `inputKind` 分到专用卡；命中返回卡片，否则 null，由 `AskQuestionCard` 落回普通表单。 */
export function renderSpecialQuestionCard(
  questions: UserQuestionSpec[],
  props: SpecialCardProps,
): ReactNode | null {
  const picked = questionDecisionRegistry.pick(questions.map((spec) => ({ ...props, spec })));
  if (!picked?.entry.Card) return null;
  const { Card } = picked.entry;
  return <Card {...picked.input} />;
}
