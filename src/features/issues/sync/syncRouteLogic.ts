/**
 * 「同步到」（Q307）的纯逻辑：单选项、选中值与路由的互转、改平台后哪些远端对象会保留。
 * 不碰 store 与 IPC，便于单测。数据按多选存，界面先只放单选。
 *
 * 本分支没有重新生成 `src/generated`：路由类型先在这里按宿主 `IssueSyncRoute` /
 * `IssueSyncRouteMirror` / `IssueSyncRouteState`（`issues/sync/routes.rs`、`route_service.rs`）
 * 本地声明，结构与生成的一致；宿主回的数据按 unknown 读、守卫缩窄。
 */
import type { IssueSyncPlatformInfo } from "../../../generated/commands";
import {
  ISSUE_SYNC_ROUTE_BUILTIN,
  ISSUE_SYNC_ROUTE_SEPARATOR,
  isIssueSyncPlatformId,
  type IssueSyncPlatformId,
} from "./constants";
import { connectionOf } from "./issueSyncLogic";

export interface IssueSyncRoute {
  platform: string;
  target: string;
}

export interface IssueSyncRouteMirror {
  platform: string;
  target: string;
  externalId: string;
  url: string;
}

export interface IssueSyncRouteState {
  issueId: string;
  routes: IssueSyncRoute[];
  mirrors: IssueSyncRouteMirror[];
}

function isRoute(value: unknown): value is IssueSyncRoute {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.platform === "string" && typeof record.target === "string";
}

function isMirror(value: unknown): value is IssueSyncRouteMirror {
  if (!isRoute(value)) return false;
  const record = value as unknown as Record<string, unknown>;
  return typeof record.externalId === "string" && typeof record.url === "string";
}

/** 读路由数组（Agent 建议、宿主回的状态共用）；不认识的条目丢掉。 */
export function routeList(raw: unknown): IssueSyncRoute[] {
  return Array.isArray(raw) ? raw.filter(isRoute) : [];
}

export interface SyncRouteOption {
  /** `平台:目标`；未连接的平台没有目标，取平台名。 */
  value: string;
  platform: IssueSyncPlatformId;
  target: string;
  /** 凭据齐、绑定已启用才能选；否则灰显并给「去连接」（打开连接向导）。 */
  enabled: boolean;
}

export function routeValue(route: Pick<IssueSyncRoute, "platform" | "target">): string {
  return `${route.platform}${ISSUE_SYNC_ROUTE_SEPARATOR}${route.target}`;
}

/** 宿主数据先当 unknown：读不到或形状不对按空处理。 */
export function platformList(raw: unknown): IssueSyncPlatformInfo[] {
  return Array.isArray(raw) ? (raw as IssueSyncPlatformInfo[]) : [];
}

/** 当前版本提供的平台各一项（系统平台不出现）。 */
export function routeOptions(platforms: unknown): SyncRouteOption[] {
  return platformList(platforms).flatMap((info) => {
    if (!info.available || !isIssueSyncPlatformId(info.platform)) return [];
    const binding = info.binding;
    const enabled =
      connectionOf(info) !== "notConnected" &&
      binding?.enabled === true &&
      binding.target.trim().length > 0;
    const target = enabled ? binding.target : "";
    return [
      {
        value: enabled ? routeValue({ platform: info.platform, target }) : info.platform,
        platform: info.platform,
        target,
        enabled,
      },
    ];
  });
}

/** 路由 → 单选值；没有路由 = 内置。 */
export function valueOfRoutes(routes: readonly IssueSyncRoute[] | null | undefined): string {
  const first = Array.isArray(routes) ? routes[0] : undefined;
  return first ? routeValue(first) : ISSUE_SYNC_ROUTE_BUILTIN;
}

/** 单选值 → 路由；内置或选了不可用的项都给空（内置）。 */
export function routesOfValue(
  value: string,
  options: readonly SyncRouteOption[],
): IssueSyncRoute[] {
  const option = options.find((o) => o.enabled && o.value === value);
  return option ? [{ platform: option.platform, target: option.target }] : [];
}

/**
 * 连接向导刚启用了 `platform` 上的 `target`：对应的那个单选值。平台没启用成、或启用的不是
 * 这个目标（别处同时改了）时为 `null`，不替用户选。
 */
export function valueOfConnected(
  options: readonly SyncRouteOption[],
  platform: string,
  target: string,
): string | null {
  const value = routeValue({ platform, target: target.trim() });
  return options.some((option) => option.enabled && option.value === value) ? value : null;
}

/** 「去连接」只有一个按钮时带哪个平台：只有一个没连接的就是它，有几个就让用户在向导里选。 */
export function soleDisconnected(options: readonly SyncRouteOption[]): IssueSyncPlatformId | null {
  const missing = options.filter((option) => !option.enabled);
  return missing.length === 1 ? (missing[0]?.platform ?? null) : null;
}

/** 宿主回的路由状态先当 unknown，读出路由与远端对象；形状不对按空处理。 */
export function routeStateOf(raw: unknown): Omit<IssueSyncRouteState, "issueId"> {
  const value = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  return {
    routes: routeList(value.routes),
    mirrors: Array.isArray(value.mirrors) ? value.mirrors.filter(isMirror) : [],
  };
}

/** 待接入卡片上 Agent 建议的路由（宿主 `AgentIntakeSuggestion.syncRoutes`）；旧宿主不带时为内置。 */
export function suggestedRoutes(agent: unknown): IssueSyncRoute[] {
  if (typeof agent !== "object" || agent === null) return [];
  return routeList((agent as Record<string, unknown>).syncRoutes);
}

/**
 * 从 `currentValue` 改成 `nextValue` 后会被留在远端、不再更新的对象：当前在同步、已有远端对象、
 * 但不在新选择里的。远端不关、不删、不评论，再选回同一目标时复用。
 */
export function keptMirrors(
  mirrors: readonly IssueSyncRouteMirror[],
  currentValue: string,
  nextValue: string,
): IssueSyncRouteMirror[] {
  if (currentValue === nextValue) return [];
  return mirrors.filter((mirror) => routeValue(mirror) === currentValue);
}
