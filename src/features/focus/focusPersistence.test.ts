import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { PERSIST_KEY } from "../../platform/storage";
import type { FocusConfigRecord, FocusPromptVersion } from "../../generated/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", () => ({ invokeCmd }));

import {
  FOCUS_PUT_DEBOUNCE_MS,
  applyFocusVersion,
  deleteFocusVersion,
  hydrateFocusStore,
  resetFocusPersistence,
} from "./focusPersistence";
import { focusConfig, useFocusStore } from "./focusStore";
import { windowCandidate } from "./focusTargets";

const terminal = windowCandidate({
  hwnd: 11,
  title: "Terminal",
  process_name: "WindowsTerminal.exe",
  pid: 1,
  width: 800,
  height: 600,
  minimized: false,
});

const initial = useFocusStore.getState();

function host(records: FocusConfigRecord[], versions: FocusPromptVersion[] = []) {
  invokeCmd.mockImplementation((cmd: string) => {
    switch (cmd) {
      case CMD.FOCUS_CONFIG_LIST:
        return Promise.resolve(records);
      case CMD.FOCUS_VERSION_LIST:
        return Promise.resolve(versions);
      case CMD.FOCUS_CONFIG_PUT:
      case CMD.FOCUS_VERSION_DELETE:
        return Promise.resolve(null);
      default:
        return Promise.reject(new Error(`unexpected ${cmd}`));
    }
  });
}

const puts = () =>
  invokeCmd.mock.calls
    .filter(([cmd]) => cmd === CMD.FOCUS_CONFIG_PUT)
    .map(([, args]) => args as { threadKey: string; configJson: string; draftPrompt: string });

const localStorage = (() => {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
    clear: () => items.clear(),
  };
})();
vi.stubGlobal("localStorage", localStorage);

beforeEach(() => {
  vi.useFakeTimers();
  invokeCmd.mockReset();
  localStorage.clear();
  resetFocusPersistence();
  useFocusStore.setState(initial, true);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("focusPersistence", () => {
  it("does not write anything before the host data has been read", async () => {
    host([]);
    useFocusStore.getState().setDraftPrompt("t1", "typed too early");
    await vi.advanceTimersByTimeAsync(FOCUS_PUT_DEBOUNCE_MS * 2);
    expect(puts()).toEqual([]);
  });

  it("loads configs, drafts and versions from the host", async () => {
    const version: FocusPromptVersion = {
      id: "v1",
      threadKey: "t1",
      prompt: "盯着终端",
      configJson: "{}",
      createdAt: 5,
    };
    host(
      [
        {
          threadKey: "t1",
          configJson: JSON.stringify({ targets: [terminal], systemPrompt: "上一版", regions: {} }),
          draftPrompt: "还没开始",
          updatedAt: 1,
        },
        { threadKey: "broken", configJson: "not json", draftPrompt: "", updatedAt: 1 },
      ],
      [version],
    );
    await hydrateFocusStore();
    const state = useFocusStore.getState();
    expect(state.hydrated).toBe(true);
    expect(state.versions).toEqual([version]);
    expect(focusConfig(state, "t1")).toMatchObject({
      systemPrompt: "上一版",
      draftPrompt: "还没开始",
    });
    expect(focusConfig(state, "t1").targets.map((c) => c.key)).toEqual(["window:11"]);
    expect(state.configByThread.broken).toBeUndefined();
    await vi.advanceTimersByTimeAsync(FOCUS_PUT_DEBOUNCE_MS * 2);
    expect(puts()).toEqual([]);
  });

  it("saves only the conversations that changed, once typing pauses", async () => {
    host([]);
    await hydrateFocusStore();
    const store = useFocusStore.getState();
    store.setDraftPrompt("t1", "盯");
    store.setDraftPrompt("t1", "盯着");
    store.setTargets("t2", [terminal]);
    expect(puts()).toEqual([]);
    await vi.advanceTimersByTimeAsync(FOCUS_PUT_DEBOUNCE_MS);
    const saved = puts();
    expect(saved.map((p) => p.threadKey).sort()).toEqual(["t1", "t2"]);
    expect(saved.find((p) => p.threadKey === "t1")?.draftPrompt).toBe("盯着");
    const stored = JSON.parse(saved.find((p) => p.threadKey === "t2")!.configJson);
    expect(stored.targets.map((c: { key: string }) => c.key)).toEqual(["window:11"]);
    expect(stored).not.toHaveProperty("draftPrompt");
  });

  it("imports old browser-stored settings the host does not have yet", async () => {
    localStorage.setItem(
      PERSIST_KEY.FOCUS_CONFIG_V1,
      JSON.stringify({
        state: {
          configByThread: {
            old: { targets: [terminal], systemPrompt: "旧的" },
            t1: { targets: [], systemPrompt: "旧的不该盖掉库里的" },
          },
        },
        version: 0,
      }),
    );
    host([
      {
        threadKey: "t1",
        configJson: JSON.stringify({ targets: [], systemPrompt: "库里的" }),
        draftPrompt: "",
        updatedAt: 1,
      },
    ]);
    await hydrateFocusStore();
    const state = useFocusStore.getState();
    expect(focusConfig(state, "old").systemPrompt).toBe("旧的");
    expect(focusConfig(state, "t1").systemPrompt).toBe("库里的");
    await vi.advanceTimersByTimeAsync(FOCUS_PUT_DEBOUNCE_MS);
    expect(puts().map((p) => p.threadKey)).toEqual(["old"]);
  });

  it("keeps nothing pending across an account reset", async () => {
    host([]);
    await hydrateFocusStore();
    useFocusStore.getState().setDraftPrompt("t1", "x");
    resetFocusPersistence();
    await vi.advanceTimersByTimeAsync(FOCUS_PUT_DEBOUNCE_MS * 2);
    expect(puts()).toEqual([]);
  });

  it("applies a version's prompt and screens to the conversation", async () => {
    host([]);
    await hydrateFocusStore();
    applyFocusVersion("t2", {
      id: "v1",
      threadKey: "t1",
      prompt: "盯着终端",
      configJson: JSON.stringify({ targets: [terminal], systemPrompt: "盯着终端", regions: {} }),
      createdAt: 1,
    });
    const config = focusConfig(useFocusStore.getState(), "t2");
    expect(config.draftPrompt).toBe("盯着终端");
    expect(config.targets.map((c) => c.key)).toEqual(["window:11"]);
  });

  it("removes a deleted version", async () => {
    const version: FocusPromptVersion = {
      id: "v1",
      threadKey: "t1",
      prompt: "p",
      configJson: "{}",
      createdAt: 1,
    };
    host([], [version]);
    await hydrateFocusStore();
    await deleteFocusVersion("v1");
    expect(invokeCmd).toHaveBeenCalledWith(CMD.FOCUS_VERSION_DELETE, {
      id: "v1",
      scopeToken: expect.anything(),
    });
    expect(useFocusStore.getState().versions).toEqual([]);
  });
});
