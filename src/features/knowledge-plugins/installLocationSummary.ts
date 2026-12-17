import {
  PLUGIN_WINDOW_CHROMES,
  PLUGIN_WINDOW_CHROME_DEFAULT,
  PLUGIN_WINDOW_CHROME_FRAMELESS,
  PLUGIN_SENSITIVE_PERMISSIONS,
  PLUGIN_WINDOW_WEB_KINDS,
  type PluginSensitivePermission,
  type PluginWindowChromeKind,
  type PluginWindowWebKindName,
} from "../../entities/knowledge-plugin/constants";
import {
  starterCardsSummary,
  type PluginStarterCardsSummary,
} from "../../entities/knowledge-plugin/starterCards";
import { PLUGIN_SURFACE_REF_KIND } from "../plugin-pages/constants";
import { registrableDomain } from "../plugin-window/webDomain";
import { launchWindowIdFromManifest } from "../plugin-workspace/pluginLaunchWindow";
import { isHiddenInstallPermission } from "./pluginInstallPreviewModel";

/**
 * 安装页「这个插件会出现在……」的只读摘要。
 * windows / pages / profile_items / editors 是 0.4.5 新增贡献，生成类型可能尚未包含，
 * 因此一律按 unknown 读取并用类型守卫缩窄，不手改 generated。
 */
export interface PluginInstallWindowLocation {
  id: string;
  title: string;
  chrome: PluginWindowChromeKind;
  transparent: boolean;
  /** 网页窗口的来源；普通 workspace 窗口为 `null`。 */
  web: PluginInstallWebSource | null;
  /** 它是锚点 workspace 的主窗口：点插件入口直接以独立窗口打开，不渲染面板。 */
  launchesFromEntry: boolean;
}

/** 网页窗口：workspace 只是授权与生命周期锚点，页面不加载。 */
export interface PluginInstallWebSource {
  kind: PluginWindowWebKindName;
  /** 起始地址的主机（不含路径）；地址无效时为原文。 */
  host: string;
  /** 起始地址的注册域；解析不出时同 `host`。 */
  registrableDomain: string;
  /** 白名单里的注册域（去重）。 */
  allowedDomains: string[];
}

export interface PluginInstallEditorLocation {
  id: string;
  title: string;
  extensions: string[];
}

export interface PluginInstallLocationSummary {
  sidebar: string[];
  topbar: string[];
  pages: string[];
  profileItems: string[];
  windows: PluginInstallWindowLocation[];
  /** 至少有一个窗口是主窗口（判定见 `entities/knowledge-plugin/windowLaunch.ts`）。 */
  launchesWindow: boolean;
  editors: PluginInstallEditorLocation[];
  /** 新对话示例卡；没声明时为 null。 */
  starterCards: PluginStarterCardsSummary | null;
  sensitivePermissions: PluginSensitivePermission[];
  framelessTransparent: boolean;
}

type UnknownRecord = Record<string, unknown>;

const CHROME_SET = new Set<string>(PLUGIN_WINDOW_CHROMES);
const SENSITIVE_SET = new Set<string>(PLUGIN_SENSITIVE_PERMISSIONS);
const WEB_KIND_SET = new Set<string>(PLUGIN_WINDOW_WEB_KINDS);

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function records(value: unknown): UnknownRecord[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function text(record: UnknownRecord, key: string): string | null {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function labelOf(record: UnknownRecord, key: string): string | null {
  return text(record, key) ?? text(record, "id");
}

function isChrome(value: unknown): value is PluginWindowChromeKind {
  return typeof value === "string" && CHROME_SET.has(value);
}

function isSensitive(value: string): value is PluginSensitivePermission {
  return SENSITIVE_SET.has(value);
}

function labels(items: UnknownRecord[], key: string): string[] {
  return items.map((item) => labelOf(item, key)).filter((label): label is string => !!label);
}

function isWebKind(value: unknown): value is PluginWindowWebKindName {
  return typeof value === "string" && WEB_KIND_SET.has(value);
}

function hostOf(raw: string): string | null {
  try {
    return new URL(raw).host || null;
  } catch {
    return null;
  }
}

function domainOf(host: string): string {
  return registrableDomain(new URL(`https://${host}`).hostname) ?? host;
}

function webSource(item: UnknownRecord): PluginInstallWebSource | null {
  const content = item.content;
  if (!isRecord(content) || !isWebKind(content.kind)) return null;
  const url = text(content, "url") ?? "";
  const host = hostOf(url);
  const origins = Array.isArray(content.allowed_origins) ? content.allowed_origins : [];
  const allowedHosts = origins
    .filter((value): value is string => typeof value === "string")
    .map(hostOf)
    .filter((value): value is string => !!value);
  return {
    kind: content.kind,
    host: host ?? url,
    registrableDomain: host ? domainOf(host) : url,
    allowedDomains: [...new Set(allowedHosts.map(domainOf))],
  };
}

function windowLocation(
  manifest: unknown,
  item: UnknownRecord,
): PluginInstallWindowLocation | null {
  const id = text(item, "id");
  if (!id) return null;
  const workspace = text(item, "workspace");
  const mainWindowId = workspace ? launchWindowIdFromManifest(manifest, workspace) : null;
  return {
    id,
    title: text(item, "title") ?? id,
    chrome: isChrome(item.chrome) ? item.chrome : PLUGIN_WINDOW_CHROME_DEFAULT,
    transparent: item.transparent === true,
    web: webSource(item),
    launchesFromEntry: mainWindowId === id,
  };
}

function editorLocation(item: UnknownRecord): PluginInstallEditorLocation | null {
  const id = text(item, "id");
  if (!id) return null;
  const extensions = Array.isArray(item.extensions)
    ? item.extensions.filter((value): value is string => typeof value === "string")
    : [];
  return { id, title: text(item, "title") ?? id, extensions };
}

function requestedPermissionCodes(manifest: unknown): string[] {
  if (!isRecord(manifest)) return [];
  return records(manifest.requested_permissions)
    .map((request) => text(request, "permission"))
    .filter((permission): permission is string => !!permission);
}

function ids(items: UnknownRecord[]): Set<string> {
  return new Set(items.map((item) => text(item, "id")).filter((id): id is string => !!id));
}

/**
 * 与信息条目录同一口径（`plugin-pages/pluginSurfaceCatalog.ts`）：开窗菜单项不显示，
 * 只剩开窗菜单项的条目安装后不会出现，安装页也不列。声明就没有菜单的是纯状态项，照列。
 */
function visibleProfileItems(
  manifest: unknown,
  contributions: UnknownRecord,
  workspaceIds: Set<string>,
): UnknownRecord[] {
  const pageIds = ids(records(contributions.pages));
  const survives = (menuItem: UnknownRecord): boolean => {
    const opens = isRecord(menuItem.opens) ? menuItem.opens : {};
    const id = text(opens, "id");
    if (!id) return false;
    if (opens.kind === PLUGIN_SURFACE_REF_KIND.PAGE) return pageIds.has(id);
    if (opens.kind === PLUGIN_SURFACE_REF_KIND.WORKSPACE) {
      return workspaceIds.has(id) && !launchWindowIdFromManifest(manifest, id);
    }
    return false;
  };
  return records(contributions.profile_items).filter((item) => {
    const menu = records(item.menu);
    return menu.length === 0 || menu.some(survives);
  });
}

export function summarizeInstallLocations(manifest: unknown): PluginInstallLocationSummary {
  const contributions =
    isRecord(manifest) && isRecord(manifest.contributions) ? manifest.contributions : {};
  const legacyWorkspaces = isRecord(manifest) ? records(manifest.workspaces) : [];
  const workspaces = records(contributions.workspaces);
  const windows = records(contributions.windows)
    .map((item) => windowLocation(manifest, item))
    .filter((item): item is PluginInstallWindowLocation => !!item);
  // 审阅框不列出的权限（autostart 已由「启动方式」取代，用户 11-14）也不再给风险提示。
  const sensitivePermissions = [
    ...new Set(
      requestedPermissionCodes(manifest)
        .filter(isSensitive)
        .filter((permission) => !isHiddenInstallPermission(permission)),
    ),
  ];
  // 有主窗口的锚点 workspace 没有面板（用户 11-14 定），不列在「侧栏面板」里。
  const panelWorkspaces = workspaces.filter(
    (item) => !launchWindowIdFromManifest(manifest, text(item, "id") ?? ""),
  );
  return {
    sidebar: labels(workspaces.length > 0 ? panelWorkspaces : legacyWorkspaces, "title"),
    topbar: labels(records(contributions.topbar_items), "label"),
    pages: labels(records(contributions.pages), "title"),
    profileItems: labels(
      visibleProfileItems(manifest, contributions, ids([...workspaces, ...legacyWorkspaces])),
      "label",
    ),
    windows,
    launchesWindow: windows.some((item) => item.launchesFromEntry),
    editors: records(contributions.editors)
      .map(editorLocation)
      .filter((item): item is PluginInstallEditorLocation => !!item),
    starterCards: starterCardsSummary(manifest),
    sensitivePermissions,
    framelessTransparent: windows.some(
      (item) => item.transparent && item.chrome === PLUGIN_WINDOW_CHROME_FRAMELESS,
    ),
  };
}

export function hasInstallLocations(summary: PluginInstallLocationSummary): boolean {
  const listed =
    summary.sidebar.length +
    summary.topbar.length +
    summary.pages.length +
    summary.profileItems.length +
    summary.windows.length +
    summary.editors.length;
  return listed > 0 || summary.starterCards !== null;
}
