import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", () => ({ invokeCmd }));

import { useSshConnectionStore } from "../../stores/sshConnectionStore";
import type { FocusFileTarget } from "./focusFiles";
import { useFocusFileStore } from "./focusFileStore";
import { useFocusStore } from "./focusStore";
import { DEFAULT_TERMINAL_RULES } from "./focusTerminals";
import { useFocusTerminalStore } from "./focusTerminalStore";

const local: FocusFileTarget = { source: { kind: "local", path: "D:\\logs\\app.log" } };
const remote: FocusFileTarget = {
  source: { kind: "ssh", profile_id: "p1", path: "/var/log/error.log" },
  host: "prod-web-01",
};

function route(fail: Partial<Record<string, string>> = {}) {
  let next = 1;
  invokeCmd.mockImplementation((cmd: string) => {
    if (fail[cmd]) return Promise.reject(new Error(fail[cmd]));
    switch (cmd) {
      case CMD.FOCUS_FILE_WATCH_START:
        return Promise.resolve(`fw${next++}`);
      case CMD.FOCUS_WATCH_STOP:
        return Promise.resolve(true);
      case CMD.FOCUS_FILE_PEEK:
        return Promise.resolve("last line");
      default:
        return Promise.reject(new Error(`unexpected ${cmd}`));
    }
  });
}

const calls = (cmd: string) => invokeCmd.mock.calls.filter(([c]) => c === cmd).map(([, a]) => a);
const hitEvent = (classId: number) => ({
  kind: "hit" as const,
  watch_id: "fw1",
  class_id: classId,
  keyword: "error",
  line: `error ${classId}`,
  excerpt: `a\nerror ${classId}\nb`,
});

beforeEach(() => {
  invokeCmd.mockReset();
  route();
  useFocusFileStore.setState({ byThread: {}, previews: {} });
  useFocusTerminalStore.setState({ byThread: {}, previews: {} });
  useFocusStore.setState({ configByThread: {}, sessionByThread: {}, errorByThread: {} });
  useSshConnectionStore.setState({ statusByProfile: {} });
});

describe("focus file store", () => {
  it("starts one watch per file with the shared keywords and ignore list", async () => {
    const rules = { ...DEFAULT_TERMINAL_RULES, keywordMatch: false, ignore: ["/api/health"] };
    await useFocusFileStore.getState().startFor("t1", [local, remote], rules);
    expect(calls(CMD.FOCUS_FILE_WATCH_START)).toEqual([
      { source: local.source, rules: { keywords: [], ignore: ["/api/health"] } },
      { source: remote.source, rules: { keywords: [], ignore: ["/api/health"] } },
    ]);
    expect(useFocusFileStore.getState().byThread.t1.map((w) => w.watchId)).toEqual(["fw1", "fw2"]);
  });

  it("stops the files it already opened when one cannot start", async () => {
    let n = 0;
    invokeCmd.mockImplementation((cmd: string) => {
      if (cmd === CMD.FOCUS_FILE_WATCH_START) {
        n += 1;
        return n === 1 ? Promise.resolve("fw1") : Promise.reject(new Error("no such file"));
      }
      return Promise.resolve(true);
    });
    await expect(
      useFocusFileStore.getState().startFor("t1", [local, remote], DEFAULT_TERMINAL_RULES),
    ).rejects.toThrow("no such file");
    expect(calls(CMD.FOCUS_WATCH_STOP)).toEqual([{ watchId: "fw1" }]);
    expect(useFocusFileStore.getState().byThread.t1).toBeUndefined();
  });

  it("queues new error kinds, folds repeats into a count and hands them out once", async () => {
    await useFocusFileStore.getState().startFor("t1", [local], DEFAULT_TERMINAL_RULES);
    const store = () => useFocusFileStore.getState();
    expect(store().handleEvent(hitEvent(1))).toEqual({ threadKey: "t1", fresh: true });
    expect(
      store().handleEvent({ kind: "repeat", watch_id: "fw1", class_id: 1, count: 37 }),
    ).toEqual({ threadKey: "t1", fresh: false });
    store().handleEvent({
      kind: "status",
      watch_id: "fw1",
      state: "live",
      lines_per_sec: 420,
      skipped_bytes: 0,
      message: "",
    });
    expect(store().handleEvent({ ...hitEvent(1), watch_id: "other" })).toBeNull();

    const watch = store().byThread.t1[0];
    expect(watch.status?.linesPerSec).toBe(420);
    expect(watch.lastHit?.repeats).toBe(37);
    const taken = store().takeHits("t1", new Set(["fw1"]));
    expect(taken[0][1].map((h) => [h.line, h.repeats])).toEqual([["error 1", 37]]);
    expect(store().takeHits("t1", new Set(["fw1"]))).toEqual([]);
  });

  it("does not open an SSH connection just to refresh a preview", async () => {
    await useFocusFileStore.getState().refreshPreview(remote);
    expect(calls(CMD.FOCUS_FILE_PEEK)).toEqual([]);
    useSshConnectionStore.setState({ statusByProfile: { p1: "connected" } });
    await useFocusFileStore.getState().refreshPreview(remote);
    expect(useFocusFileStore.getState().previews["ssh:p1:/var/log/error.log"]).toBe("last line");
  });

  it("starts and stops with focus, and a failing file undoes the terminals", async () => {
    useFocusStore.getState().setFiles("t1", [local]);
    await useFocusStore.getState().start("t1", false);
    expect(useFocusFileStore.getState().byThread.t1).toHaveLength(1);
    await useFocusStore.getState().stop("t1");
    expect(useFocusFileStore.getState().byThread.t1).toBeUndefined();
    expect(calls(CMD.FOCUS_WATCH_STOP)).toEqual([{ watchId: "fw1" }]);

    route({ [CMD.FOCUS_FILE_WATCH_START]: "permission denied" });
    await useFocusStore.getState().start("t1", false);
    expect(useFocusStore.getState().sessionByThread.t1).toBeUndefined();
    expect(useFocusStore.getState().errorByThread.t1).toContain("permission denied");
  });
});
