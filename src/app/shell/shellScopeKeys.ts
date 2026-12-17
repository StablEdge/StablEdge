import { logger } from "../../platform/log";

/**
 * 账号作用域重建用的同级 key 前缀。
 *
 * `AppShellContent` 与 `MobileCompanionHost` 是 `<I18nAppShell>` 下的同级兄弟，曾经都直接用
 * 数字 `scopeRevision` 作 key：key 相同时 React 报「two children with the same key」，退出登录
 * （`scopeRevision` 递增 + `isAuthenticated` 翻转）时协调出错，旧主界面 DOM 残留在 `#root`
 * 里，登录页 / 新主界面被接在它后面（用户 11-05 反馈 F9）。前缀保证兄弟 key 互不相同。
 */
export const SHELL_SCOPE_KEY_PREFIX = "shell";
export const MOBILE_SCOPE_KEY_PREFIX = "mobile";
export const SKIN_SCOPE_KEY_PREFIX = "skin";
export const ME_CORE_SCOPE_KEY_PREFIX = "me-core";
const SCOPE_KEY_SEPARATOR = ":";

/** 给同级兄弟生成「前缀:scopeRevision」形式、互不冲突的 key。 */
export function scopeKey(prefix: string, scopeRevision: number): string {
  return `${prefix}${SCOPE_KEY_SEPARATOR}${scopeRevision}`;
}

/** 主壳独立容器的标记属性：登录页 / 主界面整棵子树挂在这一个节点下，换作用域时整块移除。 */
export const SHELL_ROOT_ATTR = "data-app-shell-root";
/** 残留自检日志里每个节点 className 截取的长度。 */
const STRAY_CLASS_PREVIEW_CHARS = 60;

function describeChildren(container: Element): string[] {
  return Array.from(container.children).map((el) =>
    (el.getAttribute("class") ?? el.tagName).slice(0, STRAY_CLASS_PREVIEW_CHARS),
  );
}

/**
 * 自检：主壳独立容器任何时候只该有一个。多出来说明旧子树没卸干净，打 warn 留下
 * 父节点各子节点的 className 摘要。返回容器个数（测试用）。
 */
export function checkShellRootStrays(doc: Document = document): number {
  const roots = doc.querySelectorAll(`[${SHELL_ROOT_ATTR}]`);
  const view = doc.defaultView;
  logger.debug("[shell] scope root mounted", {
    shellRoots: roots.length,
    bodyChildren: doc.body.childElementCount,
    viewport: view ? [view.innerWidth, view.innerHeight, view.devicePixelRatio] : null,
  });
  if (roots.length > 1) {
    const parent = roots[0].parentElement ?? doc.body;
    logger.warn("[shell] stray shell roots after scope switch", {
      count: roots.length,
      children: describeChildren(parent),
    });
  }
  return roots.length;
}
