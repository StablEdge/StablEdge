import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import type { FocusTargetList } from "../../generated/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", () => ({ invokeCmd }));

import {
  DRAFT_FOCUS_KEY,
  FOCUS_SYSTEM_PROMPT_MAX_CHARS,
  MAX_CHANGE_LOG,
  focusConfig,
  useFocusStore,
} from "./focusStore";
import { changedPercent, processLabel, targetKey, windowCandidate } from "./focusTargets";

const LIST: FocusTargetList = {
  displays: [{ index: 0, x: 0, y: 0, width: 2560, height: 1440, scale_factor: 1, primary: true }],
  windows: [
    {
      hwnd: 11,
      title: "Terminal",
      process_name: "WindowsTerminal.exe",
      pid: 1,
      width: 800,
      height: 600,
      minimized: false,
    },
    {
      hwnd: 22,
      title: "Chat",
      process_name: "Chat.exe",
      pid: 2,
      width: 800,
      height: 600,
      minimized: true,
    },
  ],
};

const initial = useFocusStore.getState();

function route(overrides: Partial<Record<string, (args: unknown) => unknown>> = {}) {
  let nextWatch = 1;
  invokeCmd.mockImplementation((cmd: string, args: unknown) => {
    const override = overrides[cmd];
    if (override) return Promise.resolve().then(() => override(args));
    switch (cmd) {
      case CMD.FOCUS_LIST_TARGETS:
        return Promise.resolve(LIST);
      case CMD.FOCUS_PREVIEW:
        return Promise.resolve("data:image/jpeg;base64,AA");
      case CMD.FOCUS_WATCH_START:
        return Promise.resolve(`w${nextWatch++}`);
      case CMD.FOCUS_WATCH_STOP:
        return Promise.resolve(true);
      default:
        return Promise.reject(new Error(`unexpected ${cmd}`));
    }
  });
}

/** 列出候选并把指定 key 设为 `thread` 的专注画面。 */
async function pick(thread: string, keys: string[]) {
  await useFocusStore.getState().loadCandidates();
  const { candidates } = useFocusStore.getState();
  useFocusStore.getState().setTargets(
    thread,
    keys.map((key) => candidates.find((c) => c.key === key)!),
  );
}

const change = (watchId: string) => ({
  watch_id: watchId,
  target: { kind: "window" as const, hwnd: 11 },
  region: { x: 0, y: 0, width: 32, height: 16 },
  changed_cells: 2,
  total_cells: 100,
  forced: false,
});

beforeEach(() => {
  invokeCmd.mockReset();
  useFocusStore.setState(initial, true);
});

describe("focusTargets", () => {
  it("keys and labels", () => {
    expect(targetKey({ kind: "window", hwnd: 5 })).toBe("window:5");
    expect(targetKey({ kind: "display", index: 1 })).toBe("display:1");
    expect(processLabel("WindowsTerminal.EXE")).toBe("WindowsTerminal");
    expect(changedPercent(3, 12)).toBe(25);
    expect(changedPercent(1, 0)).toBe(0);
  });
});

describe("focusStore", () => {
  it("lists displays first and skips previews of minimized windows", async () => {
    route();
    await useFocusStore.getState().loadCandidates();
    const { candidates, previews } = useFocusStore.getState();
    expect(candidates.map((c) => c.key)).toEqual(["display:0", "window:11", "window:22"]);
    expect(previews["window:22"]).toBeNull();
    expect(previews["window:11"]).toMatch(/^data:image/);
    const previewed = invokeCmd.mock.calls.filter(([cmd]) => cmd === CMD.FOCUS_PREVIEW);
    expect(previewed).toHaveLength(2);
  });

  it("keeps settings per conversation and caps the system prompt", async () => {
    route();
    await pick("t1", ["window:11"]);
    useFocusStore.getState().setSystemPrompt("t2", "x".repeat(FOCUS_SYSTEM_PROMPT_MAX_CHARS + 5));
    const state = useFocusStore.getState();
    expect(focusConfig(state, "t1").targets.map((c) => c.key)).toEqual(["window:11"]);
    expect(focusConfig(state, "t1").systemPrompt).toBe("");
    expect(focusConfig(state, "t2").systemPrompt).toHaveLength(FOCUS_SYSTEM_PROMPT_MAX_CHARS);
  });

  it("starts one watch per target with the wallpaper choice", async () => {
    route();
    await pick("t1", ["display:0", "window:11"]);
    await useFocusStore.getState().start("t1", true);
    const starts = invokeCmd.mock.calls.filter(([cmd]) => cmd === CMD.FOCUS_WATCH_START);
    expect(starts.map(([, args]) => args)).toEqual([
      { target: { kind: "display", index: 0 }, solidWallpaper: true, regions: null },
      { target: { kind: "window", hwnd: 11 }, solidWallpaper: true, regions: null },
    ]);
    const session = useFocusStore.getState().sessionByThread.t1;
    expect(session?.watches.map((w) => w.watchId)).toEqual(["w1", "w2"]);
  });

  it("keeps crop and masks per target, drops them with the target, and starts with them", async () => {
    route();
    await pick("t1", ["display:0", "window:11"]);
    const crop = { x: 0.1, y: 0.2, width: 0.5, height: 0.5 };
    const mask = { x: 0, y: 0, width: 0.1, height: 0.1 };
    const store = useFocusStore.getState();
    store.setRegions("t1", "window:11", { crop, masks: [mask] });
    store.setRegions("t1", "display:0", { crop: null, masks: [] });
    expect(focusConfig(useFocusStore.getState(), "t1").regions).toEqual({
      "window:11": { crop, masks: [mask] },
    });

    await useFocusStore.getState().start("t1", false);
    const starts = invokeCmd.mock.calls.filter(([cmd]) => cmd === CMD.FOCUS_WATCH_START);
    expect(starts.map(([, args]) => (args as { regions: unknown }).regions)).toEqual([
      null,
      { crop, masks: [mask] },
    ]);
    expect(useFocusStore.getState().sessionByThread.t1?.watches[1].regions).toEqual({
      crop,
      masks: [mask],
    });

    await useFocusStore.getState().stop("t1");
    const { candidates } = useFocusStore.getState();
    useFocusStore.getState().setTargets("t1", [candidates.find((c) => c.key === "display:0")!]);
    expect(focusConfig(useFocusStore.getState(), "t1").regions).toEqual({});
  });

  it("stops the watches it already started when a later start fails", async () => {
    let calls = 0;
    route({
      [CMD.FOCUS_WATCH_START]: () => {
        calls += 1;
        if (calls === 2) throw new Error("boom");
        return "w1";
      },
    });
    await pick("t1", ["display:0", "window:11"]);
    await useFocusStore.getState().start("t1", false);
    expect(useFocusStore.getState().sessionByThread.t1).toBeUndefined();
    expect(useFocusStore.getState().errorByThread.t1).toBe("boom");
    expect(invokeCmd).toHaveBeenCalledWith(CMD.FOCUS_WATCH_STOP, { watchId: "w1" });
  });

  it("routes changes to the conversation that owns the watch, newest first and capped", async () => {
    route();
    await pick("t1", ["window:11"]);
    await useFocusStore.getState().start("t1", false);
    useFocusStore.getState().handleChange(change("someone-else"));
    expect(useFocusStore.getState().sessionByThread.t1?.changes).toHaveLength(0);
    for (let i = 0; i < MAX_CHANGE_LOG + 5; i++)
      useFocusStore.getState().handleChange(change("w1"));
    const session = useFocusStore.getState().sessionByThread.t1!;
    expect(session.changes).toHaveLength(MAX_CHANGE_LOG);
    expect(session.changes[0].id).toBeGreaterThan(session.changes[1].id);
    expect(session.watches[0].lastChangeAt).not.toBeNull();
  });

  it("marks stopped watches and only asks the host to stop live ones", async () => {
    route();
    await pick("t1", ["display:0", "window:11"]);
    await useFocusStore.getState().start("t1", false);
    useFocusStore
      .getState()
      .handleStopped({ watch_id: "w2", reason: "target_gone", message: "window closed" });
    expect(useFocusStore.getState().sessionByThread.t1?.watches[1].stopped).toEqual({
      reason: "target_gone",
      message: "window closed",
    });
    invokeCmd.mockClear();
    await useFocusStore.getState().stop("t1");
    expect(useFocusStore.getState().sessionByThread.t1).toBeUndefined();
    expect(invokeCmd.mock.calls).toEqual([[CMD.FOCUS_WATCH_STOP, { watchId: "w1" }]]);
  });

  it("moves a draft's settings and running focus into the conversation on first send", async () => {
    route();
    await pick(DRAFT_FOCUS_KEY, ["window:11"]);
    useFocusStore.getState().setSystemPrompt(DRAFT_FOCUS_KEY, "  盯着终端  ");
    await useFocusStore.getState().start(DRAFT_FOCUS_KEY, false);
    expect(useFocusStore.getState().consumeForSend("t9")).toEqual({ system_prompt: "盯着终端" });
    const state = useFocusStore.getState();
    expect(state.sessionByThread.t9?.watches[0].watchId).toBe("w1");
    expect(state.sessionByThread[DRAFT_FOCUS_KEY]).toBeUndefined();
    expect(state.configByThread[DRAFT_FOCUS_KEY]).toBeUndefined();
    expect(focusConfig(state, "t9").targets.map((c) => c.key)).toEqual(["window:11"]);
  });

  it("records a version only once focus has started, and moves draft versions on first send", async () => {
    const version = {
      id: "v1",
      threadKey: DRAFT_FOCUS_KEY,
      prompt: "盯着终端",
      configJson: "{}",
      createdAt: 1,
    };
    route({ [CMD.FOCUS_VERSION_RECORD]: () => version, [CMD.FOCUS_CONFIG_MOVE]: () => null });
    await pick(DRAFT_FOCUS_KEY, ["window:11"]);
    useFocusStore.getState().setSystemPrompt(DRAFT_FOCUS_KEY, "盯着终端");
    expect(invokeCmd.mock.calls.some(([cmd]) => cmd === CMD.FOCUS_VERSION_RECORD)).toBe(false);

    await useFocusStore.getState().start(DRAFT_FOCUS_KEY, false);
    await vi.waitFor(() => expect(useFocusStore.getState().versions).toHaveLength(1));
    const record = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.FOCUS_VERSION_RECORD)!;
    expect(record[1]).toMatchObject({ threadKey: DRAFT_FOCUS_KEY, prompt: "盯着终端" });
    expect(JSON.parse((record[1] as { configJson: string }).configJson).targets).toHaveLength(1);

    useFocusStore.getState().consumeForSend("t9");
    expect(useFocusStore.getState().versions[0].threadKey).toBe("t9");
    await vi.waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith(CMD.FOCUS_CONFIG_MOVE, {
        fromThreadKey: DRAFT_FOCUS_KEY,
        toThreadKey: "t9",
        scopeToken: expect.anything(),
      }),
    );
  });

  it("does not record a version when focus fails to start", async () => {
    route({
      [CMD.FOCUS_WATCH_START]: () => {
        throw new Error("boom");
      },
    });
    await pick("t1", ["window:11"]);
    await useFocusStore.getState().start("t1", false);
    expect(invokeCmd.mock.calls.some(([cmd]) => cmd === CMD.FOCUS_VERSION_RECORD)).toBe(false);
  });

  it("rebinds saved windows to their new handles when the list is loaded", async () => {
    route();
    const stale = windowCandidate({ ...LIST.windows[0], hwnd: 99 });
    const regions = { crop: { x: 0, y: 0, width: 0.5, height: 0.5 }, masks: [] };
    useFocusStore.setState({
      configByThread: {
        t1: { targets: [stale], systemPrompt: "", regions: { "window:99": regions } },
      },
    });
    await useFocusStore.getState().loadCandidates();
    const config = focusConfig(useFocusStore.getState(), "t1");
    expect(config.targets.map((c) => c.key)).toEqual(["window:11"]);
    expect(config.regions).toEqual({ "window:11": regions });
  });
});
