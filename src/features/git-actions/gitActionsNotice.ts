/**
 * Git 状态栏写操作的结果提示与错误码映射：宿主错误码 → `workspace` 命名空间下的 i18n 键。
 *
 * 有专门文案的码是 `ERROR_CODE` 里的全部 `GIT_OPS_*`（登记在 `gitErrorCodes.ts`）与 `FORGE_*`
 *（登记在 `forgeErrorCodes.ts`），文案键为 `gitActions.error.<码>`；其余码走通用文案 + 详情。
 */
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";

export type GitNoticeTone = "success" | "error" | "info";

/** 状态栏里的一行结果提示：`key` 是 `workspace` 命名空间下的 i18n 键。 */
export interface GitNotice {
  tone: GitNoticeTone;
  key: string;
  params?: Record<string, string | number>;
  /** 折叠在悬停提示里的详情（宿主已脱敏）。 */
  detail?: string;
  at: number;
}

/** 宿主已知、有专门文案的错误码：Git 写操作域全部 `GIT_OPS_*` 与平台域全部 `FORGE_*`。 */
const KNOWN_ERROR_PREFIXES = ["GIT_OPS_", "FORGE_"] as const;

export const KNOWN_ERRORS: ReadonlySet<string> = new Set<string>(
  Object.values(ERROR_CODE).filter((code) =>
    KNOWN_ERROR_PREFIXES.some((prefix) => code.startsWith(prefix)),
  ),
);

const GENERIC_ERROR_KEY = "gitActions.error.generic";

/** 「交给 Agent」写不进输入框（对话视图已卸载）时抛出的错误名。 */
export const ASSIST_DELIVERY_ERROR = "AssistDeliveryError";
const ASSIST_DELIVERY_KEY = "gitActions.assist.noComposer";

/** 仓库根的比较键：统一分隔符、去尾斜杠、忽略大小写（Windows / macOS 默认大小写不敏感）。 */
export function rootKey(root: string): string {
  return root.replace(/\\/g, "/").replace(/\/+$/, "").toLocaleLowerCase();
}

export function notice(
  tone: GitNoticeTone,
  key: string,
  params?: GitNotice["params"],
  detail?: string,
): GitNotice {
  return { tone, key, params, detail, at: Date.now() };
}

export function errorNotice(error: unknown): GitNotice {
  if (CommandError.is(error)) {
    const key = KNOWN_ERRORS.has(error.code) ? `gitActions.error.${error.code}` : GENERIC_ERROR_KEY;
    return notice("error", key, undefined, error.message);
  }
  if (error instanceof Error && error.name === ASSIST_DELIVERY_ERROR) {
    return notice("error", ASSIST_DELIVERY_KEY);
  }
  return notice("error", GENERIC_ERROR_KEY, undefined, String(error));
}

/** 缺代码托管账号、令牌失效：这两条提示旁边给「连接账号」，当场打开连接向导。 */
const ACCOUNT_ERROR_KEYS: ReadonlySet<string> = new Set([
  `gitActions.error.${ERROR_CODE.FORGE_ACCOUNT_REQUIRED}`,
  `gitActions.error.${ERROR_CODE.FORGE_TOKEN_INVALID}`,
]);

export function needsAccount(item: Pick<GitNotice, "tone" | "key">): boolean {
  return item.tone === "error" && ACCOUNT_ERROR_KEYS.has(item.key);
}

export function isCode(error: unknown, code: string): boolean {
  return CommandError.is(error) && error.code === code;
}
