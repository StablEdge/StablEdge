/**
 * `[shell_end …]` → 终端卡头部徽标。纯函数：只看 reason / code 等字符串与数字，不碰组件。
 *
 * 返回 null 表示「沿用旧逻辑」：exited 且没有额外标注（退出码徽标与成功图标照旧），
 * 以及常驻会话 execute 卡的 still_running（会话状态由实时的会话徽标给出）。
 */
import {
  SHELL_END_CODE_SOURCE,
  SHELL_END_HINT,
  SHELL_END_REASON,
} from "../../../generated/ipc_constants";
import type { StatusTagTone } from "../../../shared/ui/StatusTag";
import type { ShellEnd } from "./shellOutcome";

export interface ShellEndBadge {
  tone: StatusTagTone;
  labelKey: string;
  titleKey?: string;
  params: Record<string, string | number>;
}

const KEY = {
  timeout: "tool.shellEnd.timeout",
  spawnFailed: "tool.shellEnd.spawnFailed",
  killed: "tool.shellEnd.killed",
  killedTooltip: "tool.shellEnd.killedTooltip",
  cancelled: "tool.shellEnd.cancelled",
  interrupted: "tool.status.interrupted",
  commandExit: "tool.shellEnd.commandExit",
  patternMatched: "tool.shellEnd.patternMatched",
  patternMatchedTooltip: "tool.shellEnd.patternMatchedTooltip",
  stillRunning: "tool.shellEnd.stillRunning",
  stillRunningWaited: "tool.shellEnd.stillRunningWaited",
  suspected: "tool.shellEnd.suspected",
  suspectedTooltip: "tool.shellEnd.suspectedTooltip",
  bareExitTooltip: "tool.shellEnd.bareExitTooltip",
  nativeMasked: "tool.shellEnd.nativeMasked",
  nativeMaskedTooltip: "tool.shellEnd.nativeMaskedTooltip",
  noMatch: "tool.shellEnd.noMatch",
  noMatchTooltip: "tool.shellEnd.noMatchTooltip",
  hasDiff: "tool.shellEnd.hasDiff",
  hasDiffTooltip: "tool.shellEnd.hasDiffTooltip",
  collapsedTooltip: "tool.shellEnd.collapsedTooltip",
  cmdChainTooltip: "tool.shellEnd.cmdChainTooltip",
  cdFailedTooltip: "tool.shellEnd.cdFailedTooltip",
  sessionExit: "tool.terminalExit",
  sessionEnded: "tool.terminalSessionEnded",
} as const;

/** 非零退出码的「不是工具坏了」标注：只降色、不改码。 */
const HINT_BADGES: Readonly<Record<string, readonly [string, string]>> = {
  [SHELL_END_HINT.NO_MATCH]: [KEY.noMatch, KEY.noMatchTooltip],
  [SHELL_END_HINT.HAS_DIFF]: [KEY.hasDiff, KEY.hasDiffTooltip],
};

function badge(
  tone: StatusTagTone,
  labelKey: string,
  params: ShellEndBadge["params"] = {},
  titleKey?: string,
): ShellEndBadge {
  return { tone, labelKey, params, titleKey };
}

/**
 * 退出码 0 但中途有原生命令失败（PowerShell oneshot）：裸 `exit` 标疑似失败并换专门的说明；
 * 后面的语句成功了只给一个降色备注，不算失败。
 */
function nativeCodeBadge(end: ShellEnd): ShellEndBadge | null {
  if (end.lastNativeCode === null) return null;
  const params = { code: end.lastNativeCode };
  if (end.hint === SHELL_END_HINT.BARE_EXIT && end.suspectedFailure) {
    return badge("wait", KEY.suspected, params, KEY.bareExitTooltip);
  }
  if (end.hint === SHELL_END_HINT.NATIVE_MASKED && end.code === 0) {
    return badge("off", KEY.nativeMasked, params, KEY.nativeMaskedTooltip);
  }
  return null;
}

function exitedBadge(end: ShellEnd): ShellEndBadge | null {
  const native = nativeCodeBadge(end);
  if (native) return native;
  if (end.suspectedFailure) return badge("wait", KEY.suspected, {}, KEY.suspectedTooltip);
  const hint = HINT_BADGES[end.hint];
  if (hint && end.code !== null && end.code !== 0) {
    return badge("off", hint[0], { code: end.code }, hint[1]);
  }
  return null;
}

function commandBadge(end: ShellEnd): ShellEndBadge {
  const code = end.code ?? "";
  const title = end.code !== 0 ? (exitTooltipKey(end) ?? undefined) : undefined;
  return badge(end.code === 0 ? "ok" : "bad", KEY.commandExit, { code }, title);
}

/** 这个结束原因只说明常驻会话里的一条命令（shell 本身可能还活着）。 */
export function shellEndIsCommandLevel(end: ShellEnd): boolean {
  return (
    end.reason === SHELL_END_REASON.COMMAND_DONE || end.reason === SHELL_END_REASON.PATTERN_MATCHED
  );
}

/**
 * 头部徽标。`sessionCard` 为真时（常驻会话的 execute 卡）still_running 交给会话徽标。
 */
export function shellEndBadge(end: ShellEnd, sessionCard = false): ShellEndBadge | null {
  switch (end.reason) {
    case SHELL_END_REASON.EXITED:
      return exitedBadge(end);
    case SHELL_END_REASON.TIMEOUT:
      return badge("bad", KEY.timeout, { seconds: end.waitSecs ?? "" });
    case SHELL_END_REASON.SPAWN_FAILED:
      return badge("bad", KEY.spawnFailed);
    case SHELL_END_REASON.KILLED:
      return end.code === null
        ? badge("off", KEY.killed)
        : badge("off", KEY.killed, { code: end.code }, KEY.killedTooltip);
    case SHELL_END_REASON.CANCELLED:
      return badge("off", KEY.cancelled);
    case SHELL_END_REASON.INTERRUPTED:
      return badge("off", KEY.interrupted);
    case SHELL_END_REASON.COMMAND_DONE:
      return commandBadge(end);
    case SHELL_END_REASON.PATTERN_MATCHED:
      return badge("ok", KEY.patternMatched, { pattern: end.pattern }, KEY.patternMatchedTooltip);
    case SHELL_END_REASON.STILL_RUNNING:
      if (sessionCard) return null;
      return end.waitSecs === null
        ? badge("run", KEY.stillRunning)
        : badge("run", KEY.stillRunningWaited, { seconds: end.waitSecs });
    default:
      return null;
  }
}

/**
 * wait / kill 紧凑行的徽标：没有终端卡的「退出码 / 会话状态」旧逻辑可回落，
 * exited 也要给一个（shell 进程本身退出了）。
 */
export function compactShellEndBadge(end: ShellEnd): ShellEndBadge | null {
  const shown = shellEndBadge(end);
  if (shown || end.reason !== SHELL_END_REASON.EXITED) return shown;
  if (end.code !== null && end.code !== 0) {
    return badge("bad", KEY.sessionExit, { code: end.code }, exitTooltipKey(end) ?? undefined);
  }
  return badge("off", KEY.sessionEnded);
}

/** 结束原因是否算失败（卡片「失败」判定的补充；exited 非零仍由旧逻辑判）。 */
export function shellEndFailed(end: ShellEnd | null): boolean {
  return end?.reason === SHELL_END_REASON.TIMEOUT || end?.reason === SHELL_END_REASON.SPAWN_FAILED;
}

/**
 * 非零退出码徽标的悬停说明：Agent 的 cd 失败停下本行、PowerShell 折叠码、CMD `&` 链各有一句；
 * 没有就用旧说明。
 */
export function exitTooltipKey(end: ShellEnd | null): string | null {
  if (end?.hint === SHELL_END_HINT.CD_FAILED) return KEY.cdFailedTooltip;
  if (end?.codeSource === SHELL_END_CODE_SOURCE.COLLAPSED) return KEY.collapsedTooltip;
  if (end?.hint === SHELL_END_HINT.CMD_CHAIN) return KEY.cmdChainTooltip;
  return null;
}
