import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const prefsSetMock = vi.hoisted(() => vi.fn());

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));

vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn() },
}));

// 按身份引导会经 authStore 连带加载 artifactOutputStore，它在模块顶层 subscribe 并读 loaded。
vi.mock("../../stores/uiPreferencesStore", () => ({
  useUiPreferences: {
    getState: () => ({ set: prefsSetMock, values: {}, loaded: false }),
    subscribe: () => () => undefined,
  },
}));

import {
  PREF_KEY_USAGE_INTRO_COMPLETED,
  PREF_KEY_USAGE_INTRO_POSTPONED,
  USAGE_INTRO_LAST_STEP_INDEX,
  USAGE_INTRO_TESTID,
} from "./constants";
import { useIntroStore } from "./introStore";
import { UsageIntroOverlay } from "./UsageIntroOverlay";

function pressKey(key: string) {
  act(() => {
    fireEvent.keyDown(window, { key });
  });
}

beforeEach(() => {
  prefsSetMock.mockClear();
  useIntroStore.setState({ activated: false, active: false, stage: "welcome", stepIndex: 0 });
});

describe("UsageIntroOverlay", () => {
  it("首次激活展示欢迎卡，开始导览后进入第一步", () => {
    act(() => useIntroStore.getState().activate());
    render(<UsageIntroOverlay />);

    expect(screen.getByTestId(USAGE_INTRO_TESTID.WELCOME)).toBeInTheDocument();
    expect(screen.queryByTestId(USAGE_INTRO_TESTID.NEXT)).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId(USAGE_INTRO_TESTID.WELCOME_START));
    expect(screen.queryByTestId(USAGE_INTRO_TESTID.WELCOME)).not.toBeInTheDocument();
    expect(screen.getByText("steps.chat.title")).toBeInTheDocument();
  });

  it("稍后再说关闭 overlay 且不写完成偏好", () => {
    act(() => useIntroStore.getState().activate());
    render(<UsageIntroOverlay />);

    fireEvent.click(screen.getByTestId(USAGE_INTRO_TESTID.WELCOME_LATER));
    expect(screen.queryByTestId(USAGE_INTRO_TESTID.OVERLAY)).not.toBeInTheDocument();
    // 589d58a85 起「稍后再说」只记一次延后，不写完成偏好。
    expect(prefsSetMock).toHaveBeenCalledTimes(1);
    expect(prefsSetMock).toHaveBeenCalledWith(PREF_KEY_USAGE_INTRO_POSTPONED, "1");
  });

  it("跳过导览直接记成已完成，不记延后，也不问布局", () => {
    act(() => useIntroStore.getState().activate());
    render(<UsageIntroOverlay />);

    fireEvent.click(screen.getByTestId(USAGE_INTRO_TESTID.WELCOME_SKIP));
    expect(screen.queryByTestId(USAGE_INTRO_TESTID.OVERLAY)).not.toBeInTheDocument();
    expect(prefsSetMock).toHaveBeenCalledWith(PREF_KEY_USAGE_INTRO_COMPLETED, "1");
    expect(prefsSetMock).not.toHaveBeenCalledWith(PREF_KEY_USAGE_INTRO_POSTPONED, "1");
    expect(useIntroStore.getState().layoutPromptPending).toBe(false);
  });

  it("进度点可跳到任意一步", () => {
    act(() => useIntroStore.getState().replayIntro());
    render(<UsageIntroOverlay />);

    const dots = screen.getAllByTestId(USAGE_INTRO_TESTID.DOT);
    expect(dots).toHaveLength(USAGE_INTRO_LAST_STEP_INDEX + 1);
    expect(dots[0]).toHaveAttribute("aria-current", "step");

    fireEvent.click(dots[1]);
    expect(useIntroStore.getState().stepIndex).toBe(1);
    expect(screen.getByText("steps.composer.title")).toBeInTheDocument();
  });

  it("方向键切换步骤，Esc 跳过并写完成偏好", () => {
    act(() => useIntroStore.getState().replayIntro());
    render(<UsageIntroOverlay />);

    pressKey("ArrowRight");
    pressKey("ArrowRight");
    expect(useIntroStore.getState().stepIndex).toBe(2);
    pressKey("ArrowLeft");
    expect(useIntroStore.getState().stepIndex).toBe(1);

    pressKey("Escape");
    expect(useIntroStore.getState().active).toBe(false);
    expect(prefsSetMock).toHaveBeenCalled();
  });

  it("快捷键步骤列出快捷键，末步显示开始使用", () => {
    act(() => useIntroStore.getState().replayIntro());
    render(<UsageIntroOverlay />);

    act(() => useIntroStore.getState().goToStep(USAGE_INTRO_LAST_STEP_INDEX - 1));
    expect(screen.getByText("shortcuts.searchAll")).toBeInTheDocument();

    pressKey("ArrowRight");
    fireEvent.click(screen.getByTestId(USAGE_INTRO_TESTID.START));
    expect(useIntroStore.getState().active).toBe(false);
  });
});
