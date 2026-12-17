/**
 * 内嵌浏览器多身份（Cookie 隔离）字面量常量（单一来源）。
 *
 * 拆成独立文件而非塞进 `constants.ts`：后者已逼近工程化强制要求 §三的常量
 * 文件行数上限（150 行），身份域另起炉灶避免继续超限。
 */

/** 默认身份 id：映射到现状共享 WebView2 环境（不落 `data_directory`），保证
 * 引入身份隔离前已存在的浏览器会话 / 历史不受影响。不可删除、不可重命名。 */
export const DEFAULT_BROWSER_IDENTITY_ID = "default";

/**
 * 身份的展示名。默认身份的名字是宿主第一次列身份时按当时的界面语言落盘的（如「默认身份」），
 * 换语言后不会跟着变；它又不可改名，所以一律显示当前语言的文案（U-17）。
 */
export function browserIdentityDisplayName(
  identity: { id: string; name: string },
  defaultLabel: string,
): string {
  return identity.id === DEFAULT_BROWSER_IDENTITY_ID ? defaultLabel : identity.name;
}

/** 身份可选的强调色标签（管理 UI 的圆点配色，纯展示用途，不影响隔离逻辑）。 */
export const BROWSER_IDENTITY_COLOR_TAGS = [
  "#3b82f6",
  "#22c55e",
  "#f59e0b",
  "#ef4444",
  "#a855f7",
  "#14b8a6",
] as const;
export type BrowserIdentityColorTag = (typeof BROWSER_IDENTITY_COLOR_TAGS)[number];

/** 新建身份时的默认强调色（数组首项）。 */
export const DEFAULT_BROWSER_IDENTITY_COLOR: BrowserIdentityColorTag =
  BROWSER_IDENTITY_COLOR_TAGS[0];

/** 身份名称最大长度（防止管理列表被超长名称撑爆）。 */
export const BROWSER_IDENTITY_NAME_MAX_LENGTH = 24;
