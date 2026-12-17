/**
 * CI/CD 前端纯逻辑（不触状态、不调 IPC）：状态归类、通知判定、触发参数表单、错误码 → 文案键。
 *
 * 方案见 `docs/ability/云端构建方案.md` §4；错误码登记在 `docs/error-codes.md` §11.1，
 * 文案键为 `workspace:cicd.error.<码>`。
 */
import type {
  CicdInput,
  CicdPreflight,
  CicdRun,
  CicdRunState,
  CicdRunUpdate,
} from "../../generated/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import { errorNotice, notice, rootKey, type GitNotice } from "../git-actions/gitActionsNotice";

/** 运行结束的状态：进入这些状态后不再变化（重跑会产生新的 attempt，由宿主重新登记）。 */
const TERMINAL_STATES: ReadonlySet<CicdRunState> = new Set<CicdRunState>([
  "success",
  "failed",
  "canceled",
  "skipped",
]);

export function isTerminal(state: CicdRunState | null | undefined): boolean {
  return !!state && TERMINAL_STATES.has(state);
}

/** 状态的色调（语义 token），徽标与列表共用。 */
export const STATE_TONE: Readonly<Record<CicdRunState, string>> = {
  queued: "text-brand",
  running: "text-brand",
  manual: "text-fg-muted",
  success: "text-success",
  failed: "text-danger",
  canceled: "text-fg-muted",
  skipped: "text-fg-muted",
};

/** 提交状态缓存键：仓库根（比较键）+ 提交。 */
export function commitKey(root: string, commit: string): string {
  return `${rootKey(root)}|${commit}`;
}

/** 运行详情缓存键：仓库根（比较键）+ 运行 id。 */
export function runKey(root: string, runId: string): string {
  return `${rootKey(root)}|${runId}`;
}

/** 任务日志缓存键。 */
export function logKey(root: string, runId: string, jobId: string): string {
  return `${runKey(root, runId)}|${jobId}`;
}

/**
 * 是否该发桌面通知：只在运行**进入**终态时通知一次。
 * 多窗口都会收到同一条广播，宿主按 `notifyDedupeKey` 只弹一张卡片。
 */
export function shouldNotify(update: CicdRunUpdate): boolean {
  const state = update.run?.state;
  if (!isTerminal(state)) return false;
  return update.previous !== state && !isTerminal(update.previous);
}

export function notifyDedupeKey(update: CicdRunUpdate): string {
  return `cicd:${update.run?.id ?? update.commit}:${update.run?.state ?? "none"}`;
}

/** 触发参数表单的初始值：有默认值用默认值，布尔缺省 `false`，选项缺省第一项。 */
export function initialInputValues(inputs: readonly CicdInput[]): Record<string, string> {
  const values: Record<string, string> = {};
  for (const input of inputs) {
    if (input.default !== null) values[input.name] = input.default;
    else if (input.kind === "boolean") values[input.name] = "false";
    else if (input.kind === "choice" && input.options.length > 0)
      values[input.name] = input.options[0]!;
    else values[input.name] = "";
  }
  return values;
}

export interface InputsCheck {
  /** 去掉空值后的参数（空串不发给平台，让平台用 CI 里声明的默认值）。 */
  values: Record<string, string>;
  /** 必填但为空的参数名。 */
  missing: string[];
  /** 声明为数字但填的不是数字的参数名。 */
  invalid: string[];
}

export function checkInputs(
  inputs: readonly CicdInput[],
  raw: Readonly<Record<string, string>>,
): InputsCheck {
  const values: Record<string, string> = {};
  const missing: string[] = [];
  const invalid: string[] = [];
  for (const input of inputs) {
    const value = (raw[input.name] ?? "").trim();
    if (!value) {
      if (input.required) missing.push(input.name);
      continue;
    }
    if (input.kind === "number" && !Number.isFinite(Number(value))) invalid.push(input.name);
    values[input.name] = value;
  }
  return { values, missing, invalid };
}

/** 运行前检查结论：有阻断项不能运行；有警告项需要用户勾选确认。 */
export function preflightVerdict(preflight: CicdPreflight | null): {
  blocked: boolean;
  needsAck: boolean;
} {
  const checks = preflight?.checks ?? [];
  return {
    blocked: checks.some((c) => c.level === "block"),
    needsAck: checks.some((c) => c.level === "warn"),
  };
}

/** 本期有专门文案的 CI/CD 错误码（`CICD_*` 全部）。 */
const CICD_ERRORS: ReadonlySet<string> = new Set<string>(
  Object.values(ERROR_CODE).filter((code) => code.startsWith("CICD_")),
);

/** 宿主错误 → 提示：`CICD_*` 走 `cicd.error.<码>`，其余（`FORGE_*` 等）沿用 Git 状态栏的映射。 */
export function cicdErrorNotice(error: unknown): GitNotice {
  if (CommandError.is(error) && CICD_ERRORS.has(error.code)) {
    return notice("error", `cicd.error.${error.code}`, undefined, error.message);
  }
  return errorNotice(error);
}

export function errorCodeOf(error: unknown): string | null {
  return CommandError.is(error) ? error.code : null;
}

/** 把日志里对齐到本地的相对路径拼成仓库内绝对路径（保留仓库根的分隔符风格）。 */
export function joinRepoPath(root: string, relative: string): string {
  const sep = root.includes("\\") ? "\\" : "/";
  const base = root.replace(/[\\/]+$/, "");
  return `${base}${sep}${relative.replace(/[\\/]+/g, sep).replace(/^[\\/]+/, "")}`;
}

/** 账号键 `platform|host|login` → `login@host`；格式不符时原样返回。 */
export function accountLabel(key: string): string {
  const parts = key.split("|");
  if (parts.length !== 3 || !parts[1] || !parts[2]) return key;
  return `${parts[2]}@${parts[1]}`;
}

/** 去掉记录里的一个键；键不存在时返回原对象（保持引用稳定，避免无谓重渲染）。 */
export function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const { [key]: _removed, ...rest } = record;
  return rest;
}

/** 运行列表的副标题：`#编号 · 分支 · 触发事件 · 时间`，缺的项跳过。 */
export function runMeta(
  run: Pick<CicdRun, "number" | "branch" | "event" | "createdAt">,
  locale: string,
): string {
  const time = run.createdAt ? new Date(run.createdAt) : null;
  const when =
    time && !Number.isNaN(time.getTime())
      ? time.toLocaleString(locale, { dateStyle: "short", timeStyle: "short" })
      : null;
  return [run.number !== null ? `#${run.number}` : null, run.branch, run.event, when]
    .filter(Boolean)
    .join(" · ");
}

/** 字节数的简短显示（KB / MB / GB，保留一位小数）。 */
export function formatBytes(bytes: number | null): string {
  if (bytes === null) return "";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${value} B` : `${value.toFixed(1)} ${units[unit]}`;
}
