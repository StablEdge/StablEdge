/**
 * UI 偏好读取失败回归：读取失败不能当作「读到了空偏好」。
 *
 * 锁三条语义：
 * 1. 首次读取失败会隔 `UI_PREF_LOAD_RETRY_DELAY_MS` 重试一次，重试成功与一次成功无异；
 * 2. 两次都失败 → `loaded` 保持 false、`loadFailed` 为 true，只记一条 warn；
 * 3. 失败状态下 `set()` 只改内存，不调 `UI_PREF_SET`（否则默认值会覆盖用户原有偏好）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommandMock = vi.hoisted(() => vi.fn());
const warnMock = vi.hoisted(() => vi.fn());

vi.mock("../platform/invoke", () => ({
  invokeCommand: invokeCommandMock,
  CommandError: { is: () => false },
}));

vi.mock("../platform/accountScope", () => ({
  captureAccountScopeToken: () => "scope-token",
}));

vi.mock("../platform/log", () => ({
  logger: { warn: warnMock, error: vi.fn() },
}));

import { CMD } from "../platform/commands";
import { UI_PREF_LOAD_RETRY_DELAY_MS, useUiPreferences } from "./uiPreferencesStore";

const SAVE_DEBOUNCE_MS = 500;
const STORED: [string, string][] = [
  ["usage.intro.completed", "1"],
  ["sidebar.collapsed", "1"],
];

function listCalls(): number {
  return invokeCommandMock.mock.calls.filter(([cmd]) => cmd === CMD.UI_PREF_LIST).length;
}

function setCalls(): unknown[][] {
  return invokeCommandMock.mock.calls.filter(([cmd]) => cmd === CMD.UI_PREF_SET);
}

/** 按顺序给出每次 UI_PREF_LIST 的结果：Error 即失败。 */
function mockListResults(...results: ([string, string][] | Error)[]): void {
  const queue = [...results];
  invokeCommandMock.mockImplementation((cmd: string) => {
    if (cmd !== CMD.UI_PREF_LIST) return Promise.resolve();
    const next = queue.shift() ?? new Error("unexpected extra list call");
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  });
}

async function loadToEnd(): Promise<void> {
  const pending = useUiPreferences.getState().load();
  await vi.advanceTimersByTimeAsync(UI_PREF_LOAD_RETRY_DELAY_MS);
  await pending;
}

beforeEach(() => {
  vi.useFakeTimers();
  invokeCommandMock.mockReset();
  warnMock.mockClear();
  useUiPreferences.setState(useUiPreferences.getInitialState(), true);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useUiPreferences.load", () => {
  it("一次读取成功：loaded 为 true，值即磁盘内容，不重试", async () => {
    mockListResults(STORED);
    await loadToEnd();

    const state = useUiPreferences.getState();
    expect(state.loaded).toBe(true);
    expect(state.loadFailed).toBe(false);
    expect(state.values).toEqual({ "usage.intro.completed": "1", "sidebar.collapsed": "1" });
    expect(listCalls()).toBe(1);
    expect(warnMock).not.toHaveBeenCalled();
  });

  it("首次失败、间隔后重试成功：loaded 为 true，值正确，不记 warn", async () => {
    mockListResults(new Error("busy"), STORED);
    const pending = useUiPreferences.getState().load();

    await vi.advanceTimersByTimeAsync(UI_PREF_LOAD_RETRY_DELAY_MS - 1);
    expect(listCalls()).toBe(1);
    expect(useUiPreferences.getState().loaded).toBe(false);
    expect(useUiPreferences.getState().loadFailed).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await pending;

    const state = useUiPreferences.getState();
    expect(listCalls()).toBe(2);
    expect(state.loaded).toBe(true);
    expect(state.loadFailed).toBe(false);
    expect(state.get("usage.intro.completed", "0")).toBe("1");
    expect(warnMock).not.toHaveBeenCalled();
  });

  it("两次都失败：loaded 保持 false、loadFailed 为 true，只记一条 warn", async () => {
    mockListResults(new Error("busy"), new Error("still busy"));
    await loadToEnd();

    const state = useUiPreferences.getState();
    expect(listCalls()).toBe(2);
    expect(state.loaded).toBe(false);
    expect(state.loadFailed).toBe(true);
    expect(state.values).toEqual({});
    expect(warnMock).toHaveBeenCalledTimes(1);
    expect(String(warnMock.mock.calls[0][0])).toContain("加载 UI 偏好失败");
  });

  it("并发调用 load 合并为一次读取：重试与 warn 都只走一遍", async () => {
    mockListResults(new Error("busy"), new Error("still busy"));
    const first = useUiPreferences.getState().load();
    const second = useUiPreferences.getState().load();
    await vi.advanceTimersByTimeAsync(UI_PREF_LOAD_RETRY_DELAY_MS);
    await Promise.all([first, second]);

    expect(listCalls()).toBe(2);
    expect(warnMock).toHaveBeenCalledTimes(1);
  });

  it("失败后再次 load 成功：清除 loadFailed，按磁盘值装载", async () => {
    mockListResults(new Error("busy"), new Error("still busy"), STORED);
    await loadToEnd();
    expect(useUiPreferences.getState().loadFailed).toBe(true);

    await loadToEnd();
    const state = useUiPreferences.getState();
    expect(state.loaded).toBe(true);
    expect(state.loadFailed).toBe(false);
    expect(state.values["sidebar.collapsed"]).toBe("1");
  });
});

describe("useUiPreferences.set", () => {
  it("加载成功后 set 防抖落盘（原有行为）", async () => {
    mockListResults(STORED);
    await loadToEnd();

    useUiPreferences.getState().set("sidebar.collapsed", "0");
    expect(useUiPreferences.getState().values["sidebar.collapsed"]).toBe("0");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);

    expect(setCalls()).toEqual([
      [CMD.UI_PREF_SET, { key: "sidebar.collapsed", value: "0", scopeToken: "scope-token" }],
    ]);
  });

  it("加载失败期间 set 只改内存，不调用 UI_PREF_SET", async () => {
    mockListResults(new Error("busy"), new Error("still busy"));
    await loadToEnd();

    useUiPreferences.getState().set("sidebar.collapsed", "0");
    useUiPreferences.getState().set("usage.intro.completed", "1");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS * 2);

    expect(useUiPreferences.getState().values).toEqual({
      "sidebar.collapsed": "0",
      "usage.intro.completed": "1",
    });
    expect(setCalls()).toEqual([]);
  });

  it("重试等待期间排队的写入，到点时已判定失败则不落盘", async () => {
    mockListResults(new Error("busy"), new Error("still busy"));
    const pending = useUiPreferences.getState().load();
    await vi.advanceTimersByTimeAsync(UI_PREF_LOAD_RETRY_DELAY_MS - 100);
    useUiPreferences.getState().set("sidebar.collapsed", "0");

    await vi.advanceTimersByTimeAsync(100);
    await pending;
    expect(useUiPreferences.getState().loadFailed).toBe(true);
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);

    expect(setCalls()).toEqual([]);
  });
});

describe("useUiPreferences.applyExternal", () => {
  const KEY = "terminal.shell.defaultKind";

  it("宿主推来的值只改内存，不调用 UI_PREF_SET", async () => {
    mockListResults(STORED);
    await loadToEnd();

    useUiPreferences.getState().applyExternal(KEY, "cmd");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);

    expect(useUiPreferences.getState().values[KEY]).toBe("cmd");
    expect(setCalls()).toEqual([]);
  });

  it("同一键还没落盘的本地修改作废：磁盘上已是宿主写的新值", async () => {
    mockListResults(STORED);
    await loadToEnd();

    useUiPreferences.getState().set(KEY, "power_shell");
    useUiPreferences.getState().applyExternal(KEY, "cmd");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);

    expect(useUiPreferences.getState().values[KEY]).toBe("cmd");
    expect(setCalls()).toEqual([]);
  });
});
