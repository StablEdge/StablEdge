/**
 * 原生拖入的主题包（`.sdt`）归谁：落在聊天输入卡片里仍是附件；落在别处（侧栏、对话流、
 * 空白处……）由主题导入接走，弹导入审阅框。
 *
 * 聊天输入框的原生拖入默认「落在各栏之外也归聚焦栏」，所以这里要先认领，
 * `useChatDropTarget` 松手时把被认领的路径剔掉，两边不会同时处理同一个包。
 *
 * 不认领的区域：聊天输入卡片（`LOCAL_FILE_DROPZONE_ATTR`）、自接原生拖入的区域
 * （文件面板 / 编辑态气泡，`FS_DROPZONE_ATTR`）、插件面板（可能声明了接收任意扩展名）、
 * 弹窗（知识库等有自己的落点）。
 */
import { FS_DROPZONE_ATTR, LOCAL_FILE_DROPZONE_ATTR, type ViewportPoint } from "./chatDropTargets";

/** 主题包扩展名（不含点，小写）。 */
export const THEME_PACKAGE_EXTENSION = "sdt";

const UNCLAIMED_ZONES = [
  `[${LOCAL_FILE_DROPZONE_ATTR}]`,
  `[${FS_DROPZONE_ATTR}]`,
  '[data-workspace-pane-kind="plugin"]',
  '[role="dialog"]',
].join(",");

export function isThemePackagePath(path: string): boolean {
  const name = path.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot > 0 && name.slice(dot + 1).toLowerCase() === THEME_PACKAGE_EXTENSION;
}

/** 落点处的元素是否让主题导入认领 `.sdt`（`null` = 没有落点元素，也认领）。 */
export function themeDropClaimsAt(element: Element | null): boolean {
  if (!element) return true;
  return !element.closest(UNCLAIMED_ZONES);
}

/** 这次原生拖入里被主题导入认领的路径（落点在输入卡片等区域时为空）。 */
export function claimedThemePackagePaths(
  paths: readonly string[],
  point: ViewportPoint | null,
): string[] {
  const themePaths = paths.filter(isThemePackagePath);
  if (themePaths.length === 0) return [];
  const element = point ? document.elementFromPoint(point.x, point.y) : null;
  return themeDropClaimsAt(element) ? themePaths : [];
}

/** 剔掉被主题导入认领的路径，剩下的仍按原逻辑处理。 */
export function withoutClaimedThemePackages(
  paths: readonly string[],
  point: ViewportPoint | null,
): string[] {
  const claimed = claimedThemePackagePaths(paths, point);
  return claimed.length === 0 ? [...paths] : paths.filter((path) => !claimed.includes(path));
}
