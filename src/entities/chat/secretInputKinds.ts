import { INPUT_KIND_SHARE_CONFIRM } from "./shareConfirmKind";
import { INPUT_KIND_TASK_ACTION_CONFIRM } from "./taskActionConfirmKind";
import { INPUT_KIND_TASK_DISPATCH_CONFIRM } from "./taskDispatchConfirmKind";

/**
 * 密钥类提问卡的 `input_kind`（与 sidecar `ask_user_tool` / `secret_env_remote` 对齐）。
 * 这些卡片只回传确认标记，值由卡片直写本机钥匙串或经宿主命令记录授权。
 */
export const SECRET_ENV_INPUT_KINDS = [
  "secret_env",
  "secret_env_delete",
  "secret_env_token_grant",
  "secret_env_remote_grant",
] as const;

export type SecretEnvInputKind = (typeof SECRET_ENV_INPUT_KINDS)[number];

/** SSH 主机首次接收密钥的授权卡（0.4.5 §二十三）。 */
export const INPUT_KIND_SECRET_ENV_REMOTE_GRANT: SecretEnvInputKind = "secret_env_remote_grant";
/** 代码托管令牌首次注入的授权卡（方案 §13.3）。 */
export const INPUT_KIND_SECRET_ENV_TOKEN_GRANT: SecretEnvInputKind = "secret_env_token_grant";

const SECRET_ENV_KIND_SET: ReadonlySet<string> = new Set(SECRET_ENV_INPUT_KINDS);

/**
 * 手机端不展开内容、只能拒绝的提问卡（`mobile-companion/snapshot`）：账号密码卡、全部密钥类卡
 * （含 SSH 主机授权卡）、Q314 插件接入卡（接入经宿主命令，只在桌面操作），以及转发给同事确认卡
 * （要在桌面核对收件人、预览脱敏后才能发），以及处理同事任务确认卡（执行走桌面待办页的同一套命令）、
 * 派待办给同事确认卡（要在桌面核对同事、按新建任务同一条路派出）。
 */
export const MOBILE_HIDDEN_INPUT_KINDS: ReadonlySet<string> = new Set([
  "credential",
  "plugin_activation",
  INPUT_KIND_SHARE_CONFIRM,
  ...SECRET_ENV_INPUT_KINDS,
  INPUT_KIND_TASK_ACTION_CONFIRM,
  INPUT_KIND_TASK_DISPATCH_CONFIRM,
]);

/**
 * 其中声明了 `secret_input` 的手机可以直接填写的卡（docs/手机随行配对方案.md §6.22）：值经端到端通道
 * 只到宿主，宿主直写钥匙串 / 保管箱。snapshot 里它们仍是 `answerable:false`，表单另走 `secret.form`；
 * 插件接入卡、转发确认卡仍只能拒绝。
 */
export const MOBILE_SECRET_FORM_KINDS: ReadonlySet<string> = new Set([
  "credential",
  ...SECRET_ENV_INPUT_KINDS,
]);

/** 手机写入后由桌面代答的作答 JSON 顶层带 `via: "phone"`（sidecar 只读 `answers`）。 */
export const ANSWER_VIA_PHONE = "phone";

/** 这张卡是不是在手机上填写的：卡片据此显示「已在手机上填写」。 */
export function isAnsweredOnPhone(answer: string | undefined): boolean {
  if (!answer) return false;
  try {
    return (JSON.parse(answer) as { via?: unknown } | null)?.via === ANSWER_VIA_PHONE;
  } catch {
    return false;
  }
}

export function isSecretEnvKind(value: unknown): value is SecretEnvInputKind {
  return typeof value === "string" && SECRET_ENV_KIND_SET.has(value);
}

/** 授权类卡片（令牌 / SSH 主机）：允许后经宿主命令记录授权。 */
export function isGrantKind(value: unknown): boolean {
  return (
    value === INPUT_KIND_SECRET_ENV_TOKEN_GRANT || value === INPUT_KIND_SECRET_ENV_REMOTE_GRANT
  );
}
