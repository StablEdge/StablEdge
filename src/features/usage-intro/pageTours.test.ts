import { beforeEach, describe, expect, it, vi } from "vitest";

const prefsSetMock = vi.hoisted(() => vi.fn());
const debugMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn(), debug: debugMock },
}));

vi.mock("../../stores/uiPreferencesStore", () => ({
  useUiPreferences: {
    getState: () => ({ set: prefsSetMock, values: {} }),
  },
}));

import { PREF_KEY_USAGE_INTRO_COMPLETED, PREF_KEY_USAGE_INTRO_SKIPPED_ALL_AT } from "./constants";
import { useIntroStore } from "./introStore";
import {
  PAGE_TOUR_DEFS,
  PAGE_TOUR_IDS,
  PAGE_TOUR_TARGET,
  pageTourCompletedPrefKey,
  pageTourIdForTab,
  resolvePageTourSteps,
  shouldAutoStartPageTour,
} from "./pageTours";

const allVisible = () => true;
const writtenKeys = () => prefsSetMock.mock.calls.map(([key]) => key as string);

beforeEach(() => {
  prefsSetMock.mockClear();
  debugMock.mockClear();
  useIntroStore.setState({
    activated: false,
    gateClaimed: false,
    active: false,
    tour: { kind: "app" },
    pageSteps: [],
    stage: "welcome",
    stepIndex: 0,
    firstRun: false,
    layoutPromptPending: false,
  });
});

describe("页面导览定义", () => {
  it("四页各 2～3 步，相邻两步不高亮同一块", () => {
    for (const id of PAGE_TOUR_IDS) {
      const steps = PAGE_TOUR_DEFS[id].steps;
      expect(steps.length).toBeGreaterThanOrEqual(2);
      expect(steps.length).toBeLessThanOrEqual(3);
      steps.slice(1).forEach((step, i) => {
        expect(step.targets[0]).not.toBe(steps[i].targets[0]);
      });
    }
  });

  it("只有这四页有导览；待办、团队、对话没有", () => {
    expect(pageTourIdForTab("kb")).toBe("kb");
    expect(pageTourIdForTab("remote-control")).toBe("remote-control");
    expect(pageTourIdForTab("issues")).toBeNull();
    expect(pageTourIdForTab("team")).toBeNull();
    expect(pageTourIdForTab("chat")).toBeNull();
  });

  it("缺锚点的步骤去掉；有备选锚点时用备选", () => {
    const visible = new Set<string>([PAGE_TOUR_TARGET.REMOTE_EMPTY]);
    const { steps, dropped } = resolvePageTourSteps("remote-control", (t) => visible.has(t));
    expect(steps).toEqual([{ id: "add", target: PAGE_TOUR_TARGET.REMOTE_EMPTY }]);
    expect(dropped).toEqual(["controls"]);
  });
});

describe("页面导览自动弹出条件", () => {
  const base = {
    prefsLoaded: true,
    pageCompletedAt: "",
    skippedAllAt: "",
    appIntroBusy: false,
    skippedByEnv: false,
  };

  it("第一次进页面时弹", () => {
    expect(shouldAutoStartPageTour(base)).toBe(true);
  });

  it("看过这一页、欢迎卡点过跳过导览、首次导览进行中、偏好没读到都不弹", () => {
    expect(shouldAutoStartPageTour({ ...base, pageCompletedAt: "2025-12-02T00:00:00Z" })).toBe(
      false,
    );
    expect(shouldAutoStartPageTour({ ...base, skippedAllAt: "2025-12-02T00:00:00Z" })).toBe(false);
    expect(shouldAutoStartPageTour({ ...base, appIntroBusy: true })).toBe(false);
    expect(shouldAutoStartPageTour({ ...base, prefsLoaded: false })).toBe(false);
    expect(shouldAutoStartPageTour({ ...base, skippedByEnv: true })).toBe(false);
  });
});

describe("introStore 页面导览", () => {
  it("开始后按这一页的步数走，走完只记这一页看过", () => {
    expect(useIntroStore.getState().startPageTour("task", { isTargetVisible: allVisible })).toBe(
      true,
    );
    const state = useIntroStore.getState();
    expect(state.active).toBe(true);
    expect(state.tour).toEqual({ kind: "page", page: "task" });
    expect(state.stage).toBe("tour");

    state.nextStep();
    state.nextStep();
    expect(useIntroStore.getState().stepIndex).toBe(2);
    useIntroStore.getState().nextStep();

    expect(useIntroStore.getState().active).toBe(false);
    expect(useIntroStore.getState().tour).toEqual({ kind: "app" });
    expect(writtenKeys()).toEqual([pageTourCompletedPrefKey("task")]);
    expect(useIntroStore.getState().layoutPromptPending).toBe(false);
  });

  it("跳过（含 Esc）只关这一页：不写 skippedAllAt，也不记首次导览完成", () => {
    useIntroStore.getState().startPageTour("kb", { isTargetVisible: allVisible });
    useIntroStore.getState().skip();
    expect(useIntroStore.getState().active).toBe(false);
    expect(writtenKeys()).toEqual([pageTourCompletedPrefKey("kb")]);
    expect(writtenKeys()).not.toContain(PREF_KEY_USAGE_INTRO_SKIPPED_ALL_AT);
    expect(writtenKeys()).not.toContain(PREF_KEY_USAGE_INTRO_COMPLETED);
  });

  it("一步都找不到锚点就不弹，并打 debug 日志", () => {
    expect(useIntroStore.getState().startPageTour("skills", { isTargetVisible: () => false })).toBe(
      false,
    );
    expect(useIntroStore.getState().active).toBe(false);
    expect(debugMock).toHaveBeenCalledTimes(1);
  });

  it("首次导览进行中不开始页面导览", () => {
    useIntroStore.getState().activate();
    expect(useIntroStore.getState().startPageTour("kb", { isTargetVisible: allVisible })).toBe(
      false,
    );
    expect(useIntroStore.getState().tour).toEqual({ kind: "app" });
  });

  it("离开这一页时收起，不记看过；别的页的收起不影响", () => {
    useIntroStore.getState().startPageTour("kb", { isTargetVisible: allVisible });
    useIntroStore.getState().abandonPageTour("task");
    expect(useIntroStore.getState().active).toBe(true);
    useIntroStore.getState().abandonPageTour("kb");
    expect(useIntroStore.getState().active).toBe(false);
    expect(prefsSetMock).not.toHaveBeenCalled();
  });

  it("欢迎卡「跳过导览」写 skippedAllAt", () => {
    useIntroStore.getState().activate();
    useIntroStore.getState().skipAll();
    expect(writtenKeys()).toContain(PREF_KEY_USAGE_INTRO_SKIPPED_ALL_AT);
  });
});
