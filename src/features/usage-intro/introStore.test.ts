import { beforeEach, describe, expect, it, vi } from "vitest";

const prefsSetMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn() },
}));

vi.mock("../../stores/uiPreferencesStore", () => ({
  useUiPreferences: {
    getState: () => ({
      set: prefsSetMock,
      values: {},
    }),
  },
}));

import {
  PREF_KEY_USAGE_INTRO_COMPLETED,
  PREF_KEY_USAGE_INTRO_COMPLETED_AT,
  PREF_KEY_USAGE_INTRO_POSTPONED,
  USAGE_INTRO_LAST_STEP_INDEX,
  USAGE_INTRO_STEP_DEFS,
  isCenteredIntroStep,
} from "./constants";
import { useIntroStore } from "./introStore";

beforeEach(() => {
  prefsSetMock.mockClear();
  useIntroStore.setState({
    activated: false,
    gateClaimed: false,
    active: false,
    stage: "welcome",
    stepIndex: 0,
    firstRun: false,
    layoutPromptPending: false,
  });
});

describe("introStore 布局询问", () => {
  it("首次导览走完后挂起布局询问，关闭后清除", () => {
    useIntroStore.getState().activate();
    useIntroStore.getState().startTour();
    useIntroStore.getState().complete();
    expect(useIntroStore.getState().layoutPromptPending).toBe(true);

    useIntroStore.getState().dismissLayoutPrompt();
    expect(useIntroStore.getState().layoutPromptPending).toBe(false);
  });

  it("首次导览跳过也会询问", () => {
    useIntroStore.getState().activate();
    useIntroStore.getState().skip();
    expect(useIntroStore.getState().layoutPromptPending).toBe(true);
  });

  it("从帮助菜单重看导览不再询问", () => {
    useIntroStore.getState().replayIntro();
    useIntroStore.getState().complete();
    expect(useIntroStore.getState().layoutPromptPending).toBe(false);
  });
});

describe("introStore.activate", () => {
  it("首次 activate 先展示欢迎卡且幂等", () => {
    useIntroStore.getState().activate();
    expect(useIntroStore.getState()).toMatchObject({
      activated: true,
      active: true,
      stage: "welcome",
      stepIndex: 0,
    });

    useIntroStore.getState().startTour();
    useIntroStore.getState().activate();
    expect(useIntroStore.getState().stage).toBe("tour");
  });

  it("普通 activate 不写完成偏好；lastChance 弹出时就记成已完成，欢迎卡照常显示", () => {
    useIntroStore.getState().activate();
    expect(prefsSetMock).not.toHaveBeenCalled();

    useIntroStore.setState({ activated: false, active: false });
    useIntroStore.getState().activate({ lastChance: true });
    expect(prefsSetMock).toHaveBeenCalledWith(PREF_KEY_USAGE_INTRO_COMPLETED, "1");
    expect(useIntroStore.getState()).toMatchObject({
      active: true,
      stage: "welcome",
      firstRun: true,
    });
  });
});

describe("introStore.claimGate / settleReturning", () => {
  it("claimGate 只认领一次，已激活时不认领", () => {
    expect(useIntroStore.getState().claimGate()).toBe(true);
    expect(useIntroStore.getState().claimGate()).toBe(false);

    useIntroStore.setState({ gateClaimed: false, activated: true });
    expect(useIntroStore.getState().claimGate()).toBe(false);
  });

  it("老用户：记成已完成，不弹导览、不问布局，之后 activate 无效", () => {
    useIntroStore.getState().settleReturning();
    expect(prefsSetMock).toHaveBeenCalledWith(PREF_KEY_USAGE_INTRO_COMPLETED, "1");
    expect(useIntroStore.getState()).toMatchObject({
      activated: true,
      active: false,
      layoutPromptPending: false,
    });

    useIntroStore.getState().activate();
    expect(useIntroStore.getState().active).toBe(false);
  });

  it("老用户之后从帮助菜单重看，看完也不问布局", () => {
    useIntroStore.getState().settleReturning();
    useIntroStore.getState().replayIntro();
    useIntroStore.getState().complete();
    expect(useIntroStore.getState().layoutPromptPending).toBe(false);
  });
});

describe("introStore welcome", () => {
  it("startTour 从第一步开始", () => {
    useIntroStore.getState().activate();
    useIntroStore.getState().startTour();
    expect(useIntroStore.getState()).toMatchObject({ active: true, stage: "tour", stepIndex: 0 });
  });

  it("postpone 只关闭本次、不写完成偏好，记一笔「稍后再说」", () => {
    useIntroStore.getState().activate();
    useIntroStore.getState().postpone();
    expect(useIntroStore.getState().active).toBe(false);
    expect(prefsSetMock).toHaveBeenCalledTimes(1);
    expect(prefsSetMock).toHaveBeenCalledWith(PREF_KEY_USAGE_INTRO_POSTPONED, "1");
    expect(prefsSetMock).not.toHaveBeenCalledWith(PREF_KEY_USAGE_INTRO_COMPLETED, "1");
  });
});

describe("introStore navigation", () => {
  it("nextStep 逐步前进至末步后 complete", () => {
    useIntroStore.getState().activate();

    for (let i = 0; i < USAGE_INTRO_LAST_STEP_INDEX; i += 1) {
      expect(useIntroStore.getState().stepIndex).toBe(i);
      useIntroStore.getState().nextStep();
    }

    expect(useIntroStore.getState().stepIndex).toBe(USAGE_INTRO_LAST_STEP_INDEX);
    useIntroStore.getState().nextStep();

    expect(useIntroStore.getState().active).toBe(false);
    expect(prefsSetMock).toHaveBeenCalledWith(PREF_KEY_USAGE_INTRO_COMPLETED, "1");
    expect(prefsSetMock).toHaveBeenCalledWith(
      PREF_KEY_USAGE_INTRO_COMPLETED_AT,
      expect.any(String),
    );
  });

  it("prevStep 不会低于 0", () => {
    useIntroStore.getState().activate();
    useIntroStore.getState().prevStep();
    expect(useIntroStore.getState().stepIndex).toBe(0);
  });

  it("goToStep 跳到任意步并夹在范围内", () => {
    useIntroStore.getState().activate();
    useIntroStore.getState().goToStep(5);
    expect(useIntroStore.getState().stepIndex).toBe(5);
    useIntroStore.getState().goToStep(99);
    expect(useIntroStore.getState().stepIndex).toBe(USAGE_INTRO_LAST_STEP_INDEX);
    useIntroStore.getState().goToStep(-3);
    expect(useIntroStore.getState().stepIndex).toBe(0);
  });

  it("步骤总数与末步索引一致", () => {
    expect(USAGE_INTRO_STEP_DEFS.length - 1).toBe(USAGE_INTRO_LAST_STEP_INDEX);
    expect(isCenteredIntroStep(USAGE_INTRO_STEP_DEFS[USAGE_INTRO_LAST_STEP_INDEX].target)).toBe(
      true,
    );
  });
});

describe("introStore.skip / complete", () => {
  it("skip 写入完成偏好并关闭", () => {
    useIntroStore.getState().activate();
    useIntroStore.getState().skip();
    expect(useIntroStore.getState().active).toBe(false);
    expect(prefsSetMock).toHaveBeenCalledWith(PREF_KEY_USAGE_INTRO_COMPLETED, "1");
  });

  it("complete 与 skip 同样落库", () => {
    useIntroStore.getState().activate();
    useIntroStore.getState().complete();
    expect(useIntroStore.getState().active).toBe(false);
    expect(prefsSetMock).toHaveBeenCalledWith(PREF_KEY_USAGE_INTRO_COMPLETED, "1");
  });
});

describe("introStore.replayIntro", () => {
  it("完成后可重新打开导览，跳过欢迎卡并重置步骤", () => {
    useIntroStore.getState().activate();
    useIntroStore.getState().startTour();
    useIntroStore.getState().nextStep();
    useIntroStore.getState().complete();
    expect(useIntroStore.getState().active).toBe(false);

    useIntroStore.getState().replayIntro();
    expect(useIntroStore.getState()).toMatchObject({
      activated: true,
      active: true,
      stage: "tour",
      stepIndex: 0,
    });
    expect(prefsSetMock).toHaveBeenCalledTimes(2);
  });
});
