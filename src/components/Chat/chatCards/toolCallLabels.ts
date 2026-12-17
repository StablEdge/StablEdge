/** 工具卡的展示名表与分类判断（哪些是紧凑行、终端、网页检索等），供 ToolCallBlock 分派。 */
import { extractJsonString } from "../../../features/chat/tool-activity/toolInputJson";
import type { ToolCallStatus } from "./ToolStatusBadges";
import { isFailedToolOutput } from "../../../features/chat/tool-output/toolOutputDisplay";
import {
  TOOL_NAME_CONVERSATION,
  TOOL_NAME_FETCH_PAGE,
  TOOL_NAME_GREP,
  TOOL_NAME_MEMORY,
  TOOL_NAME_MEMORY_READ,
  TOOL_NAME_OFFICE,
  TOOL_NAME_OFFICE_READ,
  TOOL_NAME_READ,
  TOOL_NAME_TEXT_FILE,
  TOOL_NAME_WEB_SEARCH,
  TOOL_STATUS_FAILED,
  TOOL_STATUS_INTERRUPTED,
  TOOL_STATUS_NOT_EXECUTED,
  TOOL_STATUS_RUNNING,
  TOOL_STATUS_SUCCESS,
} from "../constants";

const PLUGIN_WORKSPACE_ACTION_LABELS: Record<string, string> = {
  list: "tool.pluginWorkspace.list",
  get_context: "tool.pluginWorkspace.getContext",
  open: "tool.pluginWorkspace.open",
  invoke_action: "tool.pluginWorkspace.invokeAction",
  attach_file: "tool.pluginWorkspace.attachFile",
  attach_image: "tool.pluginWorkspace.attachImage",
  close: "tool.pluginWorkspace.close",
  worker_errors: "tool.pluginWorkspace.workerErrors",
};

/**
 * Agent 当前注册的 Skill 专用工具只有两类：
 * - skill：目录查找、加载、勘读与资源复制；
 * - skill_install：安装预览与提交。
 *
 * Skill 撰写/创建/修改不走这两个工具，而是走 file_create / file_modify 写用户
 * Skill 目录；它们必须继续命中文件编辑卡，保留 diff 供用户审阅。因此这里使用
 * 精确工具名，不用 `skill*` 前缀猜测，避免把未来的撰写工具错误脱敏。
 */
export const NON_AUTHORING_SKILL_TOOLS = new Set(["skill", "skill_install"]);

const SKILL_ACTION_LABELS: Record<string, string> = {
  list: "tool.skill.list",
  search: "tool.skill.search",
  load: "tool.skill.load",
  list_files: "tool.skill.listFiles",
  read_file: "tool.skill.readFile",
  read_section: "tool.skill.readSection",
  copy_file: "tool.skill.copyFile",
  run_script: "tool.skill.runScript",
};

const SKILL_INSTALL_ACTION_LABELS: Record<string, string> = {
  preview: "tool.skillInstall.preview",
  commit: "tool.skillInstall.commit",
};

export function getSkillToolSummary(
  toolName: string,
  input: string,
  t: (key: string) => string,
): { label: string; detail: string } | null {
  if (!NON_AUTHORING_SKILL_TOOLS.has(toolName)) return null;

  const action = extractJsonString(input, "action");
  if (toolName === "skill_install") {
    return {
      label: "Skill",
      detail: t(SKILL_INSTALL_ACTION_LABELS[action] || "tool.skillInstall.commit"),
    };
  }

  const skillName = extractJsonString(input, "skill_name");
  // `skill.action` 的 schema 默认值是 load；历史记录可能只有 skill_name。
  const resolvedAction = action || (skillName ? "load" : "");
  const actionLabel = t(SKILL_ACTION_LABELS[resolvedAction] || "tool.skill.use");
  return {
    label: "Skill",
    detail: skillName ? `${actionLabel} · ${skillName}` : actionLabel,
  };
}

export function isSkillScript(call: { toolName: string; input: string }): boolean {
  return call.toolName === "skill" && extractJsonString(call.input, "action") === "run_script";
}

/** run_script 给用户看的入参：脚本路径 + 参数，不显示入参 JSON。 */
export function buildSkillScriptDetail(input: string): string {
  const path = extractJsonString(input, "path");
  let argv: string[] = [];
  try {
    const parsed: unknown = JSON.parse(input);
    const raw = parsed && typeof parsed === "object" ? (parsed as { argv?: unknown }).argv : null;
    if (Array.isArray(raw)) argv = raw.filter((item): item is string => typeof item === "string");
  } catch {
    // 流式入参未闭合时只显示路径。
  }
  return [path, ...argv].filter(Boolean).join(" ");
}

export const TERMINAL_TOOLS = new Set(["terminal", "shell_execute"]);

export function getPluginToolLabel(
  toolName: string,
  input: string,
  t: (key: string) => string,
): string {
  if (toolName === "plugin_workspace") {
    const action = extractJsonString(input, "action");
    return t(PLUGIN_WORKSPACE_ACTION_LABELS[action] || "tool.pluginWorkspace.fallback");
  }
  if (toolName === "plugin_worker") {
    const workerId = extractJsonString(input, "worker_id");
    const method = extractJsonString(input, "method");
    const target = [workerId, method].filter(Boolean).join(".");
    return target ? `${t("tool.pluginWorker")} · ${target}` : t("tool.pluginWorker");
  }
  return "";
}

/**
 * 工具卡状态。`turnEnded` 表示所在轮次已结束（不再流式）：此时仍没有结果说明调用被中断
 * 或结果段丢失，显示「已中断」而不是永远停在「运行中」。拿不到轮次状态的调用方不传，保持旧判定。
 */
export function getToolStatus(
  output: string | undefined,
  failed: boolean | undefined,
  turnEnded = false,
  /** 结果帧 / 结果段带了 `executed: false`：工具根本没跑，优先于一切输出判定。老数据没有这个字段。 */
  executed?: boolean,
): ToolCallStatus {
  if (executed === false) return TOOL_STATUS_NOT_EXECUTED;
  if (failed || isFailedToolOutput(output)) return TOOL_STATUS_FAILED;
  if (output) return TOOL_STATUS_SUCCESS;
  return turnEnded ? TOOL_STATUS_INTERRUPTED : TOOL_STATUS_RUNNING;
}

export function toolAction(input: string): string {
  return extractJsonString(input, "action");
}

export function isCompactTool(toolName: string, input: string): boolean {
  const action = toolAction(input);
  return (
    toolName === TOOL_NAME_READ ||
    toolName === TOOL_NAME_GREP ||
    toolName === TOOL_NAME_OFFICE_READ ||
    toolName === TOOL_NAME_MEMORY_READ ||
    (toolName === TOOL_NAME_TEXT_FILE && (action === "read" || action === "search")) ||
    (toolName === TOOL_NAME_MEMORY && ["read", "search", "get"].includes(action)) ||
    (toolName === TOOL_NAME_CONVERSATION && CONVERSATION_COMPACT_ACTIONS.has(action)) ||
    (toolName === TOOL_NAME_OFFICE &&
      ["read_content", "inspect_layout", "list_versions"].includes(action))
  );
}

const CONVERSATION_COMPACT_ACTIONS: ReadonlySet<string> = new Set(["search", "get"]);

/** 对话检索行显示检索词；阅读行优先显示结果里的对话标题，取不到退回 thread_id。 */
export function buildConversationSummary(input: string, output?: string): string {
  if (toolAction(input) === "search") return extractJsonString(input, "query");
  return (
    (output ? extractJsonString(output, "title") : "") || extractJsonString(input, "thread_id")
  );
}

export function isWebResearchTool(
  toolName: string,
): toolName is typeof TOOL_NAME_FETCH_PAGE | typeof TOOL_NAME_WEB_SEARCH {
  return toolName === TOOL_NAME_FETCH_PAGE || toolName === TOOL_NAME_WEB_SEARCH;
}
