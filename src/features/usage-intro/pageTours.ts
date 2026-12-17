/**
 * 页面导览：知识库、能力中心、自动化节点、远端控制第一次打开时，在真实页面上走 2～3 步。
 * 和首次导览共用遮罩、卡片、进度点、键盘操作（{@link useIntroStore} 的 `tour` 区分是哪一套）。
 *
 * 锚点大多是 `PageHeader` 自带的（标签、操作、第二行），正文区由各页挂 `page-body`；
 * 远端控制的两步都在右上角，单独挂更细的锚点，免得相邻两步高亮同一块。
 * 文案在 `usage-intro` 命名空间的 `page.<页>.<步>.title/body`。
 */
import { PAGE_INTRO_TARGET, pageHeaderTabIntroTarget } from "../../shared/ui/pageIntroAnchors";

export const PAGE_TOUR_IDS = ["kb", "skills", "task", "remote-control"] as const;
export type PageTourId = (typeof PAGE_TOUR_IDS)[number];

/** 远端控制页自己挂的锚点。 */
export const PAGE_TOUR_TARGET = {
  /** 顶部「添加远端控制」按钮。 */
  REMOTE_ADD: "remote-add",
  /** 还没有账号时正文里的两张入口卡（顶部不再有「添加」）。 */
  REMOTE_EMPTY: "remote-empty",
  /** 顶部总开关和「设置」小图标。 */
  REMOTE_CONTROLS: "remote-controls",
} as const;

export interface PageTourStepDef {
  id: string;
  /** 按顺序找第一个在页面上看得见的锚点；都找不到这一步就去掉。 */
  targets: readonly string[];
}

export interface PageTourDef {
  id: PageTourId;
  steps: readonly PageTourStepDef[];
}

export const PAGE_TOUR_DEFS: Record<PageTourId, PageTourDef> = {
  kb: {
    id: "kb",
    steps: [
      { id: "tabs", targets: [PAGE_INTRO_TARGET.TABS] },
      { id: "body", targets: [PAGE_INTRO_TARGET.BODY] },
      { id: "local", targets: [pageHeaderTabIntroTarget("local")] },
    ],
  },
  skills: {
    id: "skills",
    steps: [
      { id: "tabs", targets: [PAGE_INTRO_TARGET.TABS] },
      { id: "toolbar", targets: [PAGE_INTRO_TARGET.TOOLBAR] },
      { id: "actions", targets: [PAGE_INTRO_TARGET.ACTIONS] },
    ],
  },
  task: {
    id: "task",
    steps: [
      { id: "tabs", targets: [PAGE_INTRO_TARGET.TABS] },
      { id: "actions", targets: [PAGE_INTRO_TARGET.ACTIONS] },
      { id: "body", targets: [PAGE_INTRO_TARGET.BODY] },
    ],
  },
  "remote-control": {
    id: "remote-control",
    steps: [
      { id: "add", targets: [PAGE_TOUR_TARGET.REMOTE_ADD, PAGE_TOUR_TARGET.REMOTE_EMPTY] },
      { id: "controls", targets: [PAGE_TOUR_TARGET.REMOTE_CONTROLS] },
    ],
  },
};

/** 一级页对应的页面导览；没有导览的页返回 null（待办、团队这一版不做）。 */
export function pageTourIdForTab(tab: string): PageTourId | null {
  return (PAGE_TOUR_IDS as readonly string[]).includes(tab) ? (tab as PageTourId) : null;
}

/** 某页「看过页面导览」的偏好键（ui_prefs，按账号）。删掉它再进这一页就会重新弹。 */
export function pageTourCompletedPrefKey(page: PageTourId): string {
  return `usage.intro.page.${page}.completedAt`;
}

export interface ResolvedPageTourStep {
  id: string;
  target: string;
}

/**
 * 导览开始时定下这一次走哪几步：每步取第一个看得见的锚点，一个都没有就去掉。
 * 返回留下的步骤和被去掉的步骤 id（调用方打 debug 日志）。
 */
export function resolvePageTourSteps(
  page: PageTourId,
  isTargetVisible: (target: string) => boolean,
): { steps: ResolvedPageTourStep[]; dropped: string[] } {
  const steps: ResolvedPageTourStep[] = [];
  const dropped: string[] = [];
  for (const step of PAGE_TOUR_DEFS[page].steps) {
    const target = step.targets.find(isTargetVisible);
    if (target) steps.push({ id: step.id, target });
    else dropped.push(step.id);
  }
  return { steps, dropped };
}

export interface PageTourAutoStartInput {
  prefsLoaded: boolean;
  /** 这一页的完成时间偏好（没有为空串）。 */
  pageCompletedAt: string;
  /** 欢迎卡点过「跳过导览」的时间（没有为空串）。 */
  skippedAllAt: string;
  /** 首次导览或它结束后的「调整布局」询问还在。 */
  appIntroBusy: boolean;
  skippedByEnv: boolean;
}

/** 进入页面时要不要自动弹这一页的导览（纯函数）。 */
export function shouldAutoStartPageTour(input: PageTourAutoStartInput): boolean {
  return (
    input.prefsLoaded &&
    !input.pageCompletedAt &&
    !input.skippedAllAt &&
    !input.appIntroBusy &&
    !input.skippedByEnv
  );
}
