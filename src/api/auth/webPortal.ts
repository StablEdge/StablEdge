/**
 * 网页端（UF）入口地址（Q-99 方案甲）。
 *
 * 网页端没有独立的实名页，也没有 `/login` 这类独立路由：实名框是登录后在主框架里弹出的。所以
 * 「去网页实名」打开网页端根路径 `<网页基址>/`——未登录会先进登录页，登录后自动弹出实名框。
 * 以后网页端提供直达实名的路由时，只需改 `WEB_PORTAL_ENTRY_PATH` 这一个常量。
 *
 * 网页基址是服务器表条目的可选字段 `webUrl`，与 `urls` / `agentUrl` 走同一套
 * 按环境下发的机制（`scripts/servers.*.json.example` → `scripts/encrypt-servers.mjs` →
 * `serverRegistry.ts::_B`）；发版前由 `scripts/check-release-servers.mjs` 拦截生产表缺值或占位。
 *
 * 运行时取不到有效基址（缺失、空串、占位、非 http(s)）时返回 `null`，调用方不显示按钮，
 * 绝不打开空地址或占位地址。
 */
import { getActiveServer } from "./serverRegistry";

/** 网页端入口路径（根路径）；未登录先进登录页，登录后自动弹出实名框。 */
export const WEB_PORTAL_ENTRY_PATH = "/";

/** 允许交给系统浏览器打开的协议。 */
const WEB_PORTAL_PROTOCOLS: ReadonlySet<string> = new Set(["http:", "https:"]);

const TRAILING_SLASHES = /\/+$/;

/**
 * 校验并规范化网页基址：去首尾空白与末尾斜杠。空值、占位（不是合法 URL）、
 * 非 http(s) 协议、或带查询串 / 片段的值一律返回 `null`。
 */
export function normalizeWebBaseUrl(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (!WEB_PORTAL_PROTOCOLS.has(parsed.protocol) || !parsed.hostname) return null;
  if (parsed.search || parsed.hash) return null;
  return trimmed.replace(TRAILING_SLASHES, "");
}

/** 由网页基址拼出网页端入口地址（`<基址>/`）；基址无效时为 `null`。 */
export function webEntryUrlFrom(rawBase: string | null | undefined): string | null {
  const base = normalizeWebBaseUrl(rawBase);
  return base ? `${base}${WEB_PORTAL_ENTRY_PATH}` : null;
}

/** 当前服务器（autoRoute 选中的条目）的网页端入口地址；取不到有效基址时为 `null`。 */
export function resolveWebEntryUrl(): string | null {
  return webEntryUrlFrom(getActiveServer()?.webUrl);
}
