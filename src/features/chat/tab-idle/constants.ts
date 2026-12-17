/** 「关闭空闲对话」：本次运行里多久没摆在屏幕上才算空闲（用户 11-26 定 30 分钟）。 */
export const IDLE_TAB_UNVIEWED_MS = 30 * 60_000;

/** 在「折叠空闲对话」的拦截原因之外，关闭还要多拦的几种。 */
export const IDLE_CLOSE_BLOCK_REASON = {
  /** 正摆在任一栏的屏幕上。 */
  VISIBLE: "visible",
  /** 意外中断、还没被看到。 */
  INTERRUPTED: "interrupted",
  /** 标签前置。 */
  PINNED: "pinned",
  /** 主从对话（胶囊）里的标签：关闭要走胶囊自己的收口。 */
  CAPSULE: "capsule",
  /** 输入框里有没发的内容。 */
  DRAFT: "draft",
  /** 不到 `IDLE_TAB_UNVIEWED_MS` 前还看过。 */
  RECENT: "recent",
} as const;
