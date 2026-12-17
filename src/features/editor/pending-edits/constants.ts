/** 跨对话待审改动（编辑器里打开的文件挂在别的对话名下）的常量。 */

/** 改动归属：当前对话 / 本项目别的对话（或子代理作用域）/ 不在任何对话的待审列表里。 */
export const EDIT_ORIGIN = {
  CURRENT: "current",
  OTHER: "other",
  NONE: "none",
} as const;
export type EditOrigin = (typeof EDIT_ORIGIN)[keyof typeof EDIT_ORIGIN];

/**
 * 跨对话查找结果的有效期：期内同一路径再查直接用缓存（每次查找宿主都要读改动缓存），
 * 期内被触发过的到期补查一次，保证最后一次变化之后的结果最迟晚这么久。
 */
export const PENDING_LOOKUP_TTL_MS = 5_000;

/** 拿不到对话标题时，提示条里显示的短 id 长度。 */
export const SHORT_THREAD_ID_LEN = 8;

/**
 * 只相对 git HEAD（不是任何对话的待审改动）时的行号槽色条：中性灰，和待审的绿 / 红区分开，
 * 免得看起来像已经保留。与 `src/index.css` 的 `.sd-git-gutter-head-*` 配对，改名需同步两处。
 */
export const HEAD_GUTTER_CLASS = {
  ADDED: "sd-git-gutter-head-added",
  MODIFIED: "sd-git-gutter-head-modified",
  DELETED: "sd-git-gutter-head-deleted",
} as const;

/** 提示条图标尺寸。 */
export const PENDING_NOTICE_ICON_SIZE = 14;
