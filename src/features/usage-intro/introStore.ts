import { create } from "zustand";
import { logger } from "../../platform/log";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import {
  PREF_KEY_USAGE_INTRO_COMPLETED,
  PREF_KEY_USAGE_INTRO_COMPLETED_AT,
  PREF_KEY_USAGE_INTRO_POSTPONED,
  PREF_KEY_USAGE_INTRO_SKIPPED_ALL_AT,
  USAGE_INTRO_STEP_COUNT,
} from "./constants";
import {
  pageTourCompletedPrefKey,
  resolvePageTourSteps,
  type PageTourId,
  type ResolvedPageTourStep,
} from "./pageTours";
import { isIntroTargetVisible } from "./useSpotlightRect";

/** `welcome`：开场欢迎卡；`tour`：分步 spotlight。 */
export type IntroStage = "welcome" | "tour";

/** 正在走哪一套：首次导览（app）还是某一页的页面导览。 */
export type IntroTour = { kind: "app" } | { kind: "page"; page: PageTourId };

const APP_TOUR: IntroTour = { kind: "app" };

/** 是否自动弹由 {@link shouldAutoStartPageTour} 判断；这里不看偏好，帮助菜单重看也走这里。 */
export interface StartPageTourOptions {
  /** 测试用：替换「锚点看不看得见」的判断。 */
  isTargetVisible?: (target: string) => boolean;
}

export interface IntroActivateOptions {
  /** 上次点过「稍后再说」：这是最后一次自动弹出，弹出时就记成已完成。 */
  lastChance?: boolean;
}

interface IntroState {
  /** `activate()` 已调用（StrictMode 幂等守卫）。 */
  activated: boolean;
  /** 启动判定已认领（判断老用户可能要异步取版本，先占住，免得重复判定）。 */
  gateClaimed: boolean;
  /** 认领启动判定；已认领或已激活时返回 false。 */
  claimGate: () => boolean;
  /** 导览 overlay 是否展示（首次导览或页面导览）。 */
  active: boolean;
  tour: IntroTour;
  /** 页面导览这一次实际要走的步骤（开始时已去掉缺锚点的）；首次导览时为空。 */
  pageSteps: readonly ResolvedPageTourStep[];
  stage: IntroStage;
  stepIndex: number;
  /** 本次导览是新安装后自动弹出的（而不是从帮助菜单重看）。 */
  firstRun: boolean;
  /** 首次导览刚结束，等待询问「要不要编辑布局」。 */
  layoutPromptPending: boolean;
  dismissLayoutPrompt: () => void;
  /** 首次自动弹出：先显示欢迎卡。 */
  activate: (options?: IntroActivateOptions) => void;
  /** 老用户升级：不弹导览、不问布局，直接记成已看过。 */
  settleReturning: () => void;
  startTour: () => void;
  /**
   * 欢迎卡「稍后再说」：本次关闭、不写完成偏好；自动弹出时记一笔，下次启动只再弹一次。
   */
  postpone: () => void;
  /** 欢迎卡「跳过导览」：直接记成已完成，以后不再自动弹，也不问布局；只能从「帮助 › 使用引导」打开。 */
  skipAll: () => void;
  nextStep: () => void;
  prevStep: () => void;
  goToStep: (index: number) => void;
  skip: () => void;
  complete: () => void;
  /** 从帮助菜单等入口重新打开导览（不依赖 pref 门控，跳过欢迎卡）。 */
  replayIntro: () => void;
  /**
   * 开始某一页的页面导览。已有导览在走、或者一步的锚点都找不到时不弹，返回 false。
   * 走完、点「跳过」或 ×、按 Esc 都只记这一页看过，不影响首次导览和别的页。
   */
  startPageTour: (page: PageTourId, options?: StartPageTourOptions) => boolean;
  /** 离开这一页时收起它的页面导览：不记看过，下次进来再弹。 */
  abandonPageTour: (page: PageTourId) => void;
}

function markIntroCompleted(): void {
  const prefs = useUiPreferences.getState();
  prefs.set(PREF_KEY_USAGE_INTRO_COMPLETED, "1");
  prefs.set(PREF_KEY_USAGE_INTRO_COMPLETED_AT, new Date().toISOString());
}

function markIntroCompletedSafely(): void {
  try {
    markIntroCompleted();
  } catch (e) {
    logger.error("写入功能介绍完成偏好失败:", e);
  }
}

/**
 * 结束导览。新安装默认只有对话区，首次导览结束（走完或跳过）后要问一句是否调整布局；
 * 从帮助菜单重看的不再问。
 */
function dismissIntro(set: (partial: Partial<IntroState>) => void, firstRun: boolean): void {
  markIntroCompletedSafely();
  set({ active: false, firstRun: false, layoutPromptPending: firstRun });
}

function markPageTourCompletedSafely(page: PageTourId): void {
  try {
    useUiPreferences.getState().set(pageTourCompletedPrefKey(page), new Date().toISOString());
  } catch (e) {
    logger.error("写入页面导览完成偏好失败:", e);
  }
}

/** 结束页面导览：只关这一页，不写首次导览的完成 / 跳过偏好，也不问布局。 */
function dismissPageTour(set: (partial: Partial<IntroState>) => void, page: PageTourId): void {
  markPageTourCompletedSafely(page);
  set({ active: false, tour: APP_TOUR, pageSteps: [] });
}

function stepCountOf(state: Pick<IntroState, "tour" | "pageSteps">): number {
  return state.tour.kind === "page" ? state.pageSteps.length : USAGE_INTRO_STEP_COUNT;
}

function clampStep(index: number, count: number): number {
  return Math.min(Math.max(0, index), Math.max(0, count - 1));
}

export const useIntroStore = create<IntroState>((set, get) => ({
  activated: false,
  gateClaimed: false,
  active: false,
  tour: APP_TOUR,
  pageSteps: [],
  stage: "welcome",
  stepIndex: 0,
  firstRun: false,
  layoutPromptPending: false,

  claimGate: () => {
    const { activated, gateClaimed } = get();
    if (activated || gateClaimed) return false;
    set({ gateClaimed: true });
    return true;
  },

  dismissLayoutPrompt: () => {
    set({ layoutPromptPending: false });
  },

  activate: (options = {}) => {
    if (get().activated) return;
    // 最后一次自动弹出：不管这次怎么关（再点「稍后再说」或直接关窗口），以后都不再自动弹。
    if (options.lastChance) markIntroCompletedSafely();
    set({
      activated: true,
      active: true,
      tour: APP_TOUR,
      pageSteps: [],
      stage: "welcome",
      stepIndex: 0,
      firstRun: true,
    });
  },

  settleReturning: () => {
    if (get().activated) return;
    markIntroCompletedSafely();
    set({ activated: true, active: false, firstRun: false, layoutPromptPending: false });
  },

  startTour: () => {
    set({ stage: "tour", stepIndex: 0 });
  },

  postpone: () => {
    if (get().firstRun) {
      try {
        useUiPreferences.getState().set(PREF_KEY_USAGE_INTRO_POSTPONED, "1");
      } catch (e) {
        logger.error("写入功能介绍稍后再说偏好失败:", e);
      }
    }
    set({ active: false });
  },

  skipAll: () => {
    markIntroCompletedSafely();
    // 连各页的页面导览也不再自动弹（开场动画不归这里管，照常播）。
    try {
      useUiPreferences
        .getState()
        .set(PREF_KEY_USAGE_INTRO_SKIPPED_ALL_AT, new Date().toISOString());
    } catch (e) {
      logger.error("写入跳过全部导览偏好失败:", e);
    }
    set({ active: false, firstRun: false, layoutPromptPending: false });
  },

  nextStep: () => {
    const state = get();
    const count = stepCountOf(state);
    if (state.stepIndex >= count - 1) {
      state.complete();
      return;
    }
    set({ stepIndex: clampStep(state.stepIndex + 1, count) });
  },

  prevStep: () => {
    const state = get();
    set({ stepIndex: clampStep(state.stepIndex - 1, stepCountOf(state)) });
  },

  goToStep: (index) => {
    set({ stepIndex: clampStep(index, stepCountOf(get())) });
  },

  skip: () => {
    const { tour, firstRun } = get();
    if (tour.kind === "page") dismissPageTour(set, tour.page);
    else dismissIntro(set, firstRun);
  },

  complete: () => {
    const { tour, firstRun } = get();
    if (tour.kind === "page") dismissPageTour(set, tour.page);
    else dismissIntro(set, firstRun);
  },

  replayIntro: () => {
    set({
      activated: true,
      active: true,
      tour: APP_TOUR,
      pageSteps: [],
      stage: "tour",
      stepIndex: 0,
      firstRun: false,
    });
  },

  startPageTour: (page, options = {}) => {
    const state = get();
    if (state.active || state.layoutPromptPending) return false;
    const { steps, dropped } = resolvePageTourSteps(
      page,
      options.isTargetVisible ?? isIntroTargetVisible,
    );
    if (dropped.length > 0) {
      logger.debug(`页面导览 ${page}：页面上找不到锚点，去掉这几步`, dropped);
    }
    if (steps.length === 0) return false;
    set({
      active: true,
      tour: { kind: "page", page },
      pageSteps: steps,
      stage: "tour",
      stepIndex: 0,
      firstRun: false,
    });
    return true;
  },

  abandonPageTour: (page) => {
    const { active, tour } = get();
    if (!active || tour.kind !== "page" || tour.page !== page) return;
    set({ active: false, tour: APP_TOUR, pageSteps: [] });
  },
}));
