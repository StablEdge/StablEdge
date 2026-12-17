/** 同步设置的纯逻辑：错误文案 key、平台状态摘要、表单初值。不碰 store 与 IPC，便于单测。 */
import type { IssueSyncPlatformInfo } from "../../../generated/commands";
import { CommandError } from "../../../platform/invoke";
import { ISSUE_ERROR } from "../../../platform/issueErrorCodes";
import {
  ISSUE_SYNC_I18N_PREFIX,
  ISSUE_SYNC_PLATFORM,
  ISSUE_SYNC_PLATFORM_OPTIONS,
  ISSUE_SYNC_REVOKED_SCRUBBED_DETAIL,
  ISSUE_SYNC_REVOKED_SCRUBBED_KEY,
  isIssueSyncPlatformId,
} from "./constants";
import { usesForgeAccount } from "./githubSyncCredential";

const SYNC_CODE_PREFIX = "ISSUE_SYNC_";

function knownSyncCode(code: string | null | undefined): code is string {
  return (
    typeof code === "string" &&
    code.startsWith(SYNC_CODE_PREFIX) &&
    (Object.values(ISSUE_ERROR) as string[]).includes(code)
  );
}

/** 错误码 → 文案 key；未知的回落到通用文案。 */
export function syncCodeKey(code: string | null | undefined): string {
  return knownSyncCode(code)
    ? `${ISSUE_SYNC_I18N_PREFIX}.error.${code}`
    : `${ISSUE_SYNC_I18N_PREFIX}.error.generic`;
}

export function syncErrorKey(error: unknown): string {
  return syncCodeKey(CommandError.is(error) ? error.code : null);
}

/** 冲突说明的展示文案：撤回清理标记换成本地化文案，其余原样。 */
export function conflictDetailText(detail: string, t: (key: string) => string): string {
  return detail === ISSUE_SYNC_REVOKED_SCRUBBED_DETAIL
    ? t(ISSUE_SYNC_REVOKED_SCRUBBED_KEY)
    : detail;
}

export type IssueSyncConnection = "notConnected" | "connected" | "syncing" | "failing";

/**
 * 有没有能用的凭据。GitHub 只认代码托管账号，没有凭据字段可填（`credentialFields` 恒为空），
 * 所以不能按「字段都填了」算——空字段表会被当成已连接；其它平台看字段是否填全。
 */
export function hasCredential(info: IssueSyncPlatformInfo): boolean {
  if (info.platform === ISSUE_SYNC_PLATFORM.GITHUB) return usesForgeAccount(info);
  return info.credentialFields.every((field) => info.storedFields.includes(field));
}

/**
 * 给不给「断开」：GitHub 的断开只停用同步（代码托管账号在别处管），所以只在同步开着时给，
 * 没有可用账号但同步还开着时也能停；其它平台断开会删凭据，存过字段就给。
 */
export function canDisconnect(info: IssueSyncPlatformInfo): boolean {
  if (info.platform === ISSUE_SYNC_PLATFORM.GITHUB) return info.binding?.enabled === true;
  return info.storedFields.length > 0;
}

/** 卡片右上角的状态：没有能用的凭据 → 未连接；有失败出站项或上次拉取失败 → 异常；启用 → 同步中。 */
export function connectionOf(info: IssueSyncPlatformInfo): IssueSyncConnection {
  if (!hasCredential(info)) return "notConnected";
  if (info.failedOutbox > 0 || info.lastErrorCode) return "failing";
  return info.binding?.enabled ? "syncing" : "connected";
}

/** 绑定表单的初值：已有绑定就用它，否则空目标 + 平台要求的空选项。 */
export function initialOptions(info: IssueSyncPlatformInfo): Record<string, string> {
  const keys = isIssueSyncPlatformId(info.platform)
    ? ISSUE_SYNC_PLATFORM_OPTIONS[info.platform]
    : [];
  const stored = info.binding?.options ?? {};
  return Object.fromEntries(keys.map((key) => [key, stored[key] ?? ""]));
}

/** 平台的「开发调试凭证」开关（宿主平台表声明）；平台没有这个开关时为空。 */
export type IssueSyncTokenOption = NonNullable<IssueSyncPlatformInfo["tokenOption"]>;

/** 已有绑定是否开着「开发调试凭证」。 */
export function isDevToken(info: IssueSyncPlatformInfo): boolean {
  const option = info.tokenOption;
  return option != null && info.binding?.options[option.key] === option.onValue;
}

/** 列空间 / 列工作项类型时带给宿主的选项：只带凭证类型；平台没有开关时不带。 */
export function tokenOptions(
  option: IssueSyncTokenOption | null | undefined,
  devToken: boolean,
): Record<string, string> {
  return option && devToken ? { [option.key]: option.onValue } : {};
}

/** 校验 / 保存用的选项：表单里的选项加上凭证类型；关掉开关时不带这个键。 */
export function withTokenOption(
  options: Record<string, string>,
  option: IssueSyncTokenOption | null | undefined,
  devToken: boolean,
): Record<string, string> {
  if (!option) return options;
  const rest = Object.fromEntries(Object.entries(options).filter(([key]) => key !== option.key));
  return { ...rest, ...tokenOptions(option, devToken) };
}

/** 能否启用：凭据齐、目标和必填选项都填了。 */
export function canEnable(
  info: IssueSyncPlatformInfo,
  target: string,
  options: Record<string, string>,
): boolean {
  return (
    connectionOf(info) !== "notConnected" &&
    target.trim().length > 0 &&
    Object.values(options).every((value) => value.trim().length > 0)
  );
}
