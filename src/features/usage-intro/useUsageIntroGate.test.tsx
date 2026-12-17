/**
 * 导览 gate × UI 偏好读取失败：读不到偏好不能当作「没看过导览」。
 *
 * 用真实的 `useUiPreferences`（只 mock IPC），锁住：重试成功后按偏好值判定；
 * 两次都失败则不激活，且只记一条 warn。另锁住老用户不弹、「稍后再说」只再弹一次。
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommandMock = vi.hoisted(() => vi.fn());
const warnMock = vi.hoisted(() => vi.fn());
const showUndoToastMock = vi.hoisted(() => vi.fn());
const projectCount = vi.hoisted(() => ({ value: 0 }));

vi.mock("../../shared/ui/undoToastStore", () => ({ showUndoToast: showUndoToastMock }));
vi.mock("../../i18n/t", () => ({ tNs: (_ns: string, key: string) => key }));
vi.mock("./localProjects", () => ({ countLocalProjects: () => projectCount.value }));

vi.mock("../../platform/invoke", () => ({
  invokeCommand: invokeCommandMock,
  CommandError: { is: () => false },
}));

vi.mock("../../platform/accountScope", () => ({
  captureAccountScopeToken: () => "scope-token",
}));

vi.mock("../../platform/log", () => ({
  logger: { warn: warnMock, error: vi.fn() },
}));

vi.mock("../../stores/configStore", () => ({
  useConfigStore: (selector: (s: { config: { setupCompleted: boolean } }) => unknown) =>
    selector({ config: { setupCompleted: true } }),
}));

vi.mock("./gate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./gate")>()),
  isUsageIntroSkippedByEnv: () => false,
}));

import { CMD } from "../../platform/commands";
import { UI_PREF_LOAD_RETRY_DELAY_MS, useUiPreferences } from "../../stores/uiPreferencesStore";
import { PREF_KEY_ANNOUNCE_FIRST_INSTALL_VERSION } from "../announcements/constants";
import {
  PREF_KEY_USAGE_INTRO_COMPLETED,
  PREF_KEY_USAGE_INTRO_POSTPONED,
  USAGE_INTRO_RETURNING_HINT_TESTID,
} from "./constants";
import { useIntroStore } from "./introStore";
import { useUsageIntroGate } from "./useUsageIntroGate";

const CURRENT_VERSION = "0.4.6";

function mockListResults(...results: ([string, string][] | Error)[]): void {
  const queue = [...results];
  invokeCommandMock.mockImplementation((cmd: string) => {
    if (cmd === CMD.APP_VERSION_INFO) return Promise.resolve({ version: CURRENT_VERSION });
    if (cmd !== CMD.UI_PREF_LIST) return Promise.resolve();
    const next = queue.shift() ?? new Error("unexpected extra list call");
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  });
}

async function mountGateAndLoad(): Promise<ReturnType<typeof vi.fn>> {
  const onEnsureChatTab = vi.fn();
  renderHook(() => useUsageIntroGate({ onEnsureChatTab }));
  await act(async () => {
    const pending = useUiPreferences.getState().load();
    await vi.advanceTimersByTimeAsync(UI_PREF_LOAD_RETRY_DELAY_MS);
    await pending;
  });
  return onEnsureChatTab;
}

/** 取当前版本要走几层 Promise，等它们都落地。 */
async function flushVersionLookup(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  invokeCommandMock.mockReset();
  warnMock.mockClear();
  showUndoToastMock.mockClear();
  projectCount.value = 0;
  useUiPreferences.setState(useUiPreferences.getInitialState(), true);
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

afterEach(() => {
  vi.useRealTimers();
});

describe("useUsageIntroGate × 偏好读取失败", () => {
  it("首次失败、重试读到已完成：不激活导览", async () => {
    mockListResults(new Error("busy"), [[PREF_KEY_USAGE_INTRO_COMPLETED, "1"]]);
    const onEnsureChatTab = await mountGateAndLoad();

    expect(useUiPreferences.getState().loaded).toBe(true);
    expect(useIntroStore.getState().activated).toBe(false);
    expect(onEnsureChatTab).not.toHaveBeenCalled();
  });

  it("首次失败、重试读到未完成：按值激活导览", async () => {
    mockListResults(new Error("busy"), []);
    const onEnsureChatTab = await mountGateAndLoad();

    expect(useUiPreferences.getState().loaded).toBe(true);
    expect(useIntroStore.getState().active).toBe(true);
    expect(onEnsureChatTab).toHaveBeenCalledTimes(1);
  });

  it("两次都失败：不激活导览，warn 只记一次", async () => {
    mockListResults(new Error("busy"), new Error("still busy"));
    const onEnsureChatTab = await mountGateAndLoad();

    expect(useUiPreferences.getState().loaded).toBe(false);
    expect(useUiPreferences.getState().loadFailed).toBe(true);
    expect(useIntroStore.getState().activated).toBe(false);
    expect(useIntroStore.getState().active).toBe(false);
    expect(onEnsureChatTab).not.toHaveBeenCalled();
    expect(warnMock).toHaveBeenCalledTimes(1);
  });
});

describe("useUsageIntroGate × 老用户与稍后再说", () => {
  it("本地已有项目：不弹导览、不问布局，记成已看过并给一条轻提示", async () => {
    projectCount.value = 2;
    mockListResults([]);
    const onEnsureChatTab = await mountGateAndLoad();

    expect(useIntroStore.getState()).toMatchObject({
      activated: true,
      active: false,
      layoutPromptPending: false,
    });
    expect(useUiPreferences.getState().values[PREF_KEY_USAGE_INTRO_COMPLETED]).toBe("1");
    expect(onEnsureChatTab).not.toHaveBeenCalled();
    expect(showUndoToastMock).toHaveBeenCalledTimes(1);
    expect(showUndoToastMock.mock.calls[0][0]).toMatchObject({
      testId: USAGE_INTRO_RETURNING_HINT_TESTID,
      message: "returningHint.message",
    });
  });

  it("首装版本早于当前版本：按老用户处理", async () => {
    mockListResults([[PREF_KEY_ANNOUNCE_FIRST_INSTALL_VERSION, "0.4.5"]]);
    const onEnsureChatTab = await mountGateAndLoad();
    await flushVersionLookup();

    expect(useIntroStore.getState().active).toBe(false);
    expect(useUiPreferences.getState().values[PREF_KEY_USAGE_INTRO_COMPLETED]).toBe("1");
    expect(onEnsureChatTab).not.toHaveBeenCalled();
    expect(showUndoToastMock).toHaveBeenCalledTimes(1);
  });

  it("首装版本就是当前版本（新装）：照常弹欢迎卡", async () => {
    mockListResults([[PREF_KEY_ANNOUNCE_FIRST_INSTALL_VERSION, CURRENT_VERSION]]);
    const onEnsureChatTab = await mountGateAndLoad();
    await flushVersionLookup();

    expect(useIntroStore.getState()).toMatchObject({ active: true, stage: "welcome" });
    expect(useUiPreferences.getState().values[PREF_KEY_USAGE_INTRO_COMPLETED]).toBeUndefined();
    expect(onEnsureChatTab).toHaveBeenCalledTimes(1);
    expect(showUndoToastMock).not.toHaveBeenCalled();
  });

  it("上次点过稍后再说：再弹这一次，弹出时就记成已完成", async () => {
    mockListResults([[PREF_KEY_USAGE_INTRO_POSTPONED, "1"]]);
    await mountGateAndLoad();

    expect(useIntroStore.getState()).toMatchObject({ active: true, stage: "welcome" });
    expect(useUiPreferences.getState().values[PREF_KEY_USAGE_INTRO_COMPLETED]).toBe("1");
  });
});
