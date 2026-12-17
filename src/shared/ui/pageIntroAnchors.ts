/**
 * 页面导览的高亮锚点（`data-usage-intro-target` 取值）。`PageHeader` 自己挂标签、操作、第二行三处；
 * 正文区由各页把 {@link pageBodyIntroAnchor} 摊到正文容器上。导览按页面定义去找，缺哪个就跳过哪步。
 */
export const PAGE_INTRO_TARGET = {
  TABS: "page-header-tabs",
  ACTIONS: "page-header-actions",
  TOOLBAR: "page-header-toolbar",
  BODY: "page-body",
} as const;

/** 单个子页标签的锚点。 */
export function pageHeaderTabIntroTarget(id: string): string {
  return `page-header-tab-${id}`;
}

export const pageBodyIntroAnchor = { "data-usage-intro-target": PAGE_INTRO_TARGET.BODY } as const;
