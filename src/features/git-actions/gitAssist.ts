/**
 * §4.9「让 Agent 处理 / 帮我提交」：宿主 `git_assist_context` 给出结构化事实（已脱敏、无凭据），
 * 这里按界面语言拼成一段文字，写进对话输入框，**不自动发送**，用户看过、补充后自己发。
 *
 * 去向：
 * - compose：复制到某个已挂载的对话输入框（多分屏时由菜单让用户挑）；
 * - new：在旁边新开一个对话，把文字放进它的输入框。
 */
import type {
  GitAssistContext,
  GitAssistRequest,
  GitAssistScenario,
} from "../../generated/commands";
import { tWorkspace } from "../../i18n";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { invokeCmd } from "../../platform/invoke";
import { insertIntoComposer } from "../chat/composerInsert";
import { askContentInSidePane } from "../side-ask/sideAsk";
import { ASSIST_DELIVERY_ERROR } from "./gitActionsNotice";

export type AssistTarget = { kind: "compose"; threadId: string } | { kind: "new" };

/** 可以交给 Agent 的失败（§4.9.1）：宿主错误码 → 场景。 */
const SCENARIO_BY_CODE: Readonly<Record<string, GitAssistScenario>> = {
  [ERROR_CODE.GIT_OPS_HOOK_FAILED]: "hook_failed",
  [ERROR_CODE.GIT_OPS_HOOK_COMMAND_MISSING]: "hook_failed",
  [ERROR_CODE.GIT_OPS_PUSH_REJECTED]: "push_rejected",
  [ERROR_CODE.GIT_OPS_PROTECTED_BRANCH]: "push_rejected",
  [ERROR_CODE.GIT_OPS_BEHIND_UPSTREAM]: "push_rejected",
  [ERROR_CODE.GIT_OPS_AUTH_FAILED]: "auth_failed",
  [ERROR_CODE.GIT_OPS_HOST_KEY_UNKNOWN]: "auth_failed",
};

export function scenarioForCode(code: string | null): GitAssistScenario | null {
  return code ? (SCENARIO_BY_CODE[code] ?? null) : null;
}

/** 写不进输入框（对话视图已卸载）时抛出，调用方按普通失败展示。 */
export class AssistDeliveryError extends Error {
  constructor() {
    super("composer unavailable");
    this.name = ASSIST_DELIVERY_ERROR;
  }
}

function list(items: readonly string[]): string {
  return items.map((item) => `  - ${item}`).join("\n");
}

/**
 * 把宿主给的事实拼成正文；字段为空的行不输出。`requestedFiles` 是请求里的文件数，
 * 多于宿主列出的（宿主有上限）时补一行说明。
 */
export function formatAssistMessage(ctx: GitAssistContext, requestedFiles = 0): string {
  const t = tWorkspace;
  const lines: string[] = [t(`gitActions.assist.intro.${ctx.scenario}`), ""];
  const push = (labelKey: string, value: string | null | undefined) => {
    if (value) lines.push(`- ${t(labelKey)}: ${value}`);
  };
  push("gitActions.assist.field.root", ctx.root);
  push("gitActions.assist.field.branch", ctx.branch);
  push("gitActions.assist.field.merge", ctx.mergeTitle);
  if (ctx.operation !== "none") {
    push("gitActions.assist.field.operation", ctx.externalOp ?? ctx.operation);
  }
  if (ctx.tracking.upstream) {
    push(
      "gitActions.assist.field.tracking",
      `${ctx.tracking.upstream} ↑${ctx.tracking.ahead} ↓${ctx.tracking.behind}`,
    );
  }
  push("gitActions.assist.field.remotes", ctx.remotes.join(", "));
  if (ctx.portableGit) push("gitActions.assist.field.git", t("gitActions.assist.portableGit"));
  if (ctx.conflicts.length > 0) {
    lines.push(`- ${t("gitActions.assist.field.conflicts")}:`, list(ctx.conflicts));
  }
  if (ctx.files.length > 0) {
    lines.push(`- ${t("gitActions.assist.field.files")}:`, list(ctx.files));
    const hidden = requestedFiles - ctx.files.length;
    if (hidden > 0) lines.push(`  ${t("gitActions.assist.moreFiles", { count: hidden })}`);
  }
  if (ctx.extra.length > 0) {
    lines.push(`- ${t("gitActions.assist.field.extra")}:`, list(ctx.extra));
  }
  if (ctx.detail) {
    lines.push(`- ${t("gitActions.assist.field.detail")}:`, "```", ctx.detail, "```");
  }
  lines.push(
    "",
    t(
      ctx.scenario === "commit"
        ? "gitActions.assist.commitSuggestion"
        : "gitActions.assist.suggestion",
    ),
  );
  return lines.join("\n");
}

/** 取背景、拼正文，写进选定的输入框（不发送）。宿主错误原样抛给调用方展示。 */
export async function handToAgent(
  root: string,
  request: GitAssistRequest,
  target: AssistTarget,
): Promise<void> {
  const ctx = await invokeCmd(CMD.GIT_ASSIST_CONTEXT, { root, request });
  const content = formatAssistMessage(ctx, request.files.length);
  const delivered =
    target.kind === "compose"
      ? insertIntoComposer(target.threadId, content)
      : askContentInSidePane(content);
  if (!delivered) throw new AssistDeliveryError();
}

/** 「让 Agent 帮我提交」：带上这些文件（绝对路径）与用户已写的提交信息草稿。 */
export function handCommitToAgent(
  root: string,
  files: readonly string[],
  draftMessage: string,
  target: AssistTarget,
): Promise<void> {
  const draft = draftMessage.trim();
  const extra = draft ? [`${tWorkspace("gitActions.assist.field.draftMessage")}: ${draft}`] : [];
  return handToAgent(root, { scenario: "commit", detail: null, files: [...files], extra }, target);
}
