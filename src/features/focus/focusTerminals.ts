/**
 * 专注盯终端的设定与文字：盯哪些应用内终端（本地 / SSH）、什么算出事（关键词、命令非零退出）、
 * 允不允许 agent 往用户开的终端里执行命令。
 *
 * 终端的 `shell_id` 只在本次运行有效：重开应用后存着的终端都对不上，按「终端已关」显示。
 */
import type { TFunction } from "i18next";
import type {
  FocusTerminalTriggerPayload,
  TerminalKind,
  TerminalOwner,
  TerminalSessionInfo,
} from "../../generated/commands";
import { SHELL_END_CODE_SOURCE } from "../../generated/ipc_constants";
import { terminalTabTitle } from "../../components/editor/terminalDisplay";

/** 与宿主 `terminal_watch::MAX_KEYWORDS` / `MAX_KEYWORD_CHARS` 一致。 */
export const MAX_TERMINAL_KEYWORDS = 32;
export const MAX_TERMINAL_KEYWORD_CHARS = 64;
/** 终端卡片上的文字缩略图取这么多行。 */
export const TERMINAL_PREVIEW_LINES = 6;
/** 专注轮次里每个终端附这么多行。 */
export const TERMINAL_EXCERPT_LINES = 60;
export const DEFAULT_TERMINAL_KEYWORDS = [
  "error",
  "failed",
  "Traceback",
  "Exception",
  "panic",
  "denied",
];

export interface FocusTerminalTarget {
  shellId: string;
  label: string;
  kind: TerminalKind;
  owner: TerminalOwner;
  /** 本地 PowerShell / Bash 带命令结束标记，Agent 自己开的本地 CMD 靠命令后缀，都能报退出码。 */
  exitCodeSupported: boolean;
}

export interface FocusTerminalRules {
  keywords: string[];
  /** 关掉时关键词留着，只是不拿来匹配。 */
  keywordMatch: boolean;
  exitCode: boolean;
  /** 允许 agent 往用户开的终端里执行命令（专注期间临时授权，结束即收回）。 */
  allowExec: boolean;
  /** 含这些词的行不算报错（终端与日志文件共用）。 */
  ignore: string[];
}

export const DEFAULT_TERMINAL_RULES: FocusTerminalRules = {
  keywords: DEFAULT_TERMINAL_KEYWORDS,
  keywordMatch: true,
  exitCode: true,
  allowExec: false,
  ignore: [],
};

export function terminalTarget(info: TerminalSessionInfo): FocusTerminalTarget {
  return {
    shellId: info.shell_id,
    label: terminalTabTitle(info),
    kind: info.kind,
    owner: info.owner,
    exitCodeSupported: info.kind === "local" && (info.shell !== "cmd" || info.owner === "agent"),
  };
}

export const isLiveTerminal = (info: TerminalSessionInfo): boolean => info.status === "running";

/** 加一个关键词：去空白、截长，与已有的（不分大小写）重复或满了就原样返回。 */
export function addKeyword(keywords: string[], raw: string): string[] {
  const keyword = raw.trim().slice(0, MAX_TERMINAL_KEYWORD_CHARS);
  if (!keyword || keywords.length >= MAX_TERMINAL_KEYWORDS) return keywords;
  const lower = keyword.toLowerCase();
  if (keywords.some((k) => k.toLowerCase() === lower)) return keywords;
  return [...keywords, keyword];
}

export function parseTerminalRules(value: unknown): FocusTerminalRules {
  if (!value || typeof value !== "object") return DEFAULT_TERMINAL_RULES;
  const raw = value as Partial<FocusTerminalRules>;
  const words = (list: unknown): string[] | null =>
    Array.isArray(list)
      ? list.filter((k): k is string => typeof k === "string").reduce(addKeyword, [])
      : null;
  return {
    keywords: words(raw.keywords) ?? DEFAULT_TERMINAL_KEYWORDS,
    keywordMatch: raw.keywordMatch !== false,
    exitCode: typeof raw.exitCode === "boolean" ? raw.exitCode : true,
    allowExec: raw.allowExec === true,
    ignore: words(raw.ignore) ?? [],
  };
}

/** 发给宿主的关键词 / 忽略行；关掉关键词匹配时不带关键词。 */
export function hostPatterns(rules: FocusTerminalRules): { keywords: string[]; ignore: string[] } {
  return { keywords: rules.keywordMatch ? rules.keywords : [], ignore: rules.ignore };
}

export function parseTerminalTargets(value: unknown): FocusTerminalTarget[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is FocusTerminalTarget =>
      Boolean(item) &&
      typeof item === "object" &&
      typeof (item as FocusTerminalTarget).shellId === "string" &&
      typeof (item as FocusTerminalTarget).label === "string",
  );
}

/** 终端的名字：标签页标题，SSH 的加上标记。`t` 须是 chat 命名空间的。 */
export function terminalLabel(target: FocusTerminalTarget, t: TFunction): string {
  return target.kind === "ssh"
    ? t("focus.terminal.sshLabel", { name: target.label })
    : target.label;
}

/**
 * 一次命中说的是什么：「命中 error」「退出码 1」。PowerShell 只知道失败、码折成 1 时（`collapsed`）
 * 说清楚，免得把 1 当成程序自己的码。老记录没有 `code_source`，按普通退出码显示。
 */
export function triggerSummary(trigger: FocusTerminalTriggerPayload, t: TFunction): string {
  if (trigger.reason !== "exit_code") {
    return t("focus.terminal.hitKeyword", { keyword: trigger.keyword ?? "" });
  }
  const key =
    trigger.code_source === SHELL_END_CODE_SOURCE.COLLAPSED
      ? "focus.terminal.hitExitCodeCollapsed"
      : "focus.terminal.hitExitCode";
  return t(key, { code: trigger.exit_code ?? "?" });
}
