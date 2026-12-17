/**
 * 网页窗口（`contributions.windows[].content`）的打包前校验。与 Rust
 * `manifest::validate_v3_window_web` 和 `plugin/protocol/v3/manifest.schema.json` 三处一致；
 * 报错文本与 Rust 字段说明相同，作者能直接照改。私网判定只覆盖字面量 IP 与本机主机名，
 * 完整地址分类以 Host 安装校验为准。
 */
import { readFileSync } from "node:fs";

export const PERMISSION_UI_WINDOW_WEB = "ui.window.web";
export const PERMISSION_UI_WINDOW_WEB_ANY = "ui.window.web_any";
export const PERMISSION_UI_WINDOW_POSITION = "ui.window.position";
export const WEB_KIND_ALLOWLIST = "web_allowlist";
export const WEB_KIND_ANY = "web_any";
export const WEB_KINDS = [WEB_KIND_ALLOWLIST, WEB_KIND_ANY];
export const REQUIRED_WEB_CHROME = "system";
export const MAX_WEB_URL_CHARS = 2048;
export const MAX_WEB_ALLOWED_ORIGINS = 16;

const WEB_PROTOCOL = "https:";
const LOCALHOST = "localhost";
const LOCAL_SUFFIXES = [".localhost", ".local"];

const PUBLIC_SUFFIXES = new Set(
  JSON.parse(
    readFileSync(new URL("../plugin/protocol/v3/public-suffixes.json", import.meta.url), "utf8"),
  ).multi_label,
);

/** 与 Rust 字段说明同文。 */
export const WEB_MESSAGES = {
  chrome: '网页窗口必须设置 chrome: "system"',
  alwaysOnTop: "网页窗口不能置顶，请删除 always_on_top",
  transparent: "网页窗口不能透明，请删除 transparent",
  allowlistPermission: "web_allowlist 需要申请 ui.window.web",
  kind: "content.kind 只能是 web_allowlist 或 web_any",
  anyPermission: "web_any 需要申请 ui.window.web_any",
  anyPosition: "声明 web_any 网页窗口时不能申请 ui.window.position",
  anyOrigins: "web_any 不写白名单，请删除 allowed_origins",
  unusedWebAnyPermission: "ui.window.web_any 需要至少一个 content.kind 为 web_any 的窗口",
  originsCount: "需要 1 到 16 项",
  originFormat: "每项写成 https://主机[:端口]，小写、不带路径和通配符",
  originPublicSuffix: "不能是公共后缀，如 com、co.uk、github.io",
  privateTarget: "不能是本机或私网地址",
  originDuplicate: "有重复项",
  urlTooLong: "过长，上限 2048 字符",
  urlScheme: "必须是 https:// 开头的完整地址",
  urlOutside: "url 的 origin 必须在 allowed_origins 里",
  unusedWebPermission: "ui.window.web 需要至少一个 content.kind 为 web_allowlist 的窗口",
};

function parseHttps(raw) {
  try {
    const url = new URL(String(raw).trim());
    return url.protocol === WEB_PROTOCOL && url.hostname ? url : null;
  } catch {
    return null;
  }
}

function privateIpv4(host) {
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) return false;
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

function privateIpv6(host) {
  const bare = host.replace(/^\[|\]$/g, "").toLowerCase();
  return bare === "::1" || bare === "::" || /^f[cd]/.test(bare) || /^fe[89ab]/.test(bare);
}

export function isPrivateTarget(url) {
  const host = url.hostname.toLowerCase();
  if (host === LOCALHOST || LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  if (host.startsWith("[")) return privateIpv6(host);
  return privateIpv4(host);
}

/** 主机是否为公共后缀（单级顶级域或内置多级表）。 */
export function isPublicSuffix(host) {
  return !host.includes(".") || PUBLIC_SUFFIXES.has(host.toLowerCase());
}

/** 只接受已规范化的 `https://host[:port]`。 */
function canonicalOrigin(raw) {
  if (typeof raw !== "string" || raw.includes("*")) return null;
  const url = parseHttps(raw);
  if (!url || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    return null;
  }
  return url.origin === raw ? url.origin : null;
}

function validateAllowlist(content, report) {
  const origins = content.allowed_origins ?? [];
  if (!Array.isArray(origins) || origins.length === 0 || origins.length > MAX_WEB_ALLOWED_ORIGINS) {
    return report("content.allowed_origins", WEB_MESSAGES.originsCount);
  }
  const seen = new Set();
  for (const raw of origins) {
    const origin = canonicalOrigin(raw);
    if (!origin) return report("content.allowed_origins", WEB_MESSAGES.originFormat);
    const url = new URL(origin);
    if (isPublicSuffix(url.hostname)) {
      return report("content.allowed_origins", WEB_MESSAGES.originPublicSuffix);
    }
    if (isPrivateTarget(url)) return report("content.allowed_origins", WEB_MESSAGES.privateTarget);
    if (seen.has(origin)) return report("content.allowed_origins", WEB_MESSAGES.originDuplicate);
    seen.add(origin);
  }
  if (!validateStartUrl(content.url, report)) return;
  if (!seen.has(new URL(content.url).origin)) report("content.url", WEB_MESSAGES.urlOutside);
}

function validateStartUrl(raw, report) {
  if (typeof raw === "string" && raw.length > MAX_WEB_URL_CHARS) {
    report("content.url", WEB_MESSAGES.urlTooLong);
    return false;
  }
  const url = parseHttps(raw);
  if (!url) {
    report("content.url", WEB_MESSAGES.urlScheme);
    return false;
  }
  if (isPrivateTarget(url)) {
    report("content.url", WEB_MESSAGES.privateTarget);
    return false;
  }
  return true;
}

/**
 * 校验一个声明了 `content` 的窗口；`report(field, message)` 收集错误。
 * `hasPermission(permission)` 查清单是否申请了该权限。
 */
export function validateWebWindow(window, hasPermission, report) {
  const content = window.content;
  if (window.chrome !== REQUIRED_WEB_CHROME) report("chrome", WEB_MESSAGES.chrome);
  if (window.always_on_top) report("always_on_top", WEB_MESSAGES.alwaysOnTop);
  if (window.transparent) report("transparent", WEB_MESSAGES.transparent);
  if (content.kind === WEB_KIND_ALLOWLIST) {
    if (!hasPermission(PERMISSION_UI_WINDOW_WEB)) {
      report("content", WEB_MESSAGES.allowlistPermission);
    }
    validateAllowlist(content, report);
    return;
  }
  if (content.kind === WEB_KIND_ANY) {
    validateWebAny(content, hasPermission, report);
    return;
  }
  report("content.kind", WEB_MESSAGES.kind);
}

function validateWebAny(content, hasPermission, report) {
  if (!hasPermission(PERMISSION_UI_WINDOW_WEB_ANY)) {
    report("content", WEB_MESSAGES.anyPermission);
  }
  if (hasPermission(PERMISSION_UI_WINDOW_POSITION)) {
    report("content", WEB_MESSAGES.anyPosition);
  }
  if (content.allowed_origins !== undefined) {
    report("content.allowed_origins", WEB_MESSAGES.anyOrigins);
  }
  validateStartUrl(content.url, report);
}

/** 反向：申请了网页权限却没有对应的网页窗口。 */
export function validateWebPermissions(windows, hasPermission, report) {
  const hasKind = (kind) => windows.some((window) => window.content?.kind === kind);
  if (hasPermission(PERMISSION_UI_WINDOW_WEB) && !hasKind(WEB_KIND_ALLOWLIST)) {
    report(WEB_MESSAGES.unusedWebPermission);
  }
  if (hasPermission(PERMISSION_UI_WINDOW_WEB_ANY) && !hasKind(WEB_KIND_ANY)) {
    report(WEB_MESSAGES.unusedWebAnyPermission);
  }
}
