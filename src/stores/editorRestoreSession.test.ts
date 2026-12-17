import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import {
  EDITOR_RESTORE_SENTINEL_CLEARED,
  EDITOR_RESTORE_STABLE_MS,
  EDITOR_TAB_DEFERRED,
  PREF_KEY_EDITOR_SESSION,
  PREF_KEY_EDITOR_SESSION_RESTORING,
} from "../components/editor/constants";
import { useEditorStore } from "./editorStore";
import { useWorkspaceStore } from "./workspaceStore";
import { __resetSessionStateForTests } from "./editorPersistence";
import { __resetRestoreSentinelForTests } from "./editorRestoreSentinel";
import type { FileEditorTab } from "./editorTabs";

const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
  CommandError: { is: () => false },
}));

const READ_CMDS: string[] = [CMD.FS_READ_TEXT, CMD.FS_READ_AS_DATA_URL];
const SESSION = {
  open: [{ path: "/ws/a.ts" }, { path: "/ws/b.md" }, { path: "/ws/pic.png" }],
  active: "/ws/b.md",
};

function findFile(path: string): FileEditorTab {
  const t = useEditorStore.getState().tabs.find((x) => x.kind === "file" && x.path === path);
  if (!t || t.kind !== "file") throw new Error(`file tab not found: ${path}`);
  return t;
}

/** 会话快照 + 可选旧哨兵；文件读取按路径返回 `content:<path>`。 */
function stubBackend(opts: { sentinel?: string | null } = {}) {
  invokeCmdMock.mockImplementation((cmd: string, args?: { key?: string; path?: string }) => {
    if (cmd === CMD.UI_PREF_GET && args?.key === PREF_KEY_EDITOR_SESSION) {
      return Promise.resolve(JSON.stringify(SESSION));
    }
    if (cmd === CMD.UI_PREF_GET && args?.key === PREF_KEY_EDITOR_SESSION_RESTORING) {
      return Promise.resolve(opts.sentinel ?? null);
    }
    if (cmd === CMD.FS_STAT) return Promise.resolve({ size: 10, is_file: true });
    if (cmd === CMD.FS_READ_TEXT) return Promise.resolve(`content:${args?.path}`);
    if (cmd === CMD.FS_READ_AS_DATA_URL) return Promise.resolve("data:image/png;base64,x");
    return Promise.resolve(undefined);
  });
}

function readCalls(): unknown[][] {
  return invokeCmdMock.mock.calls.filter(([cmd]) => READ_CMDS.includes(cmd as string));
}

function sentinelWrites(): unknown[] {
  return invokeCmdMock.mock.calls
    .filter(
      ([cmd, args]) =>
        cmd === CMD.UI_PREF_SET &&
        (args as { key?: string }).key === PREF_KEY_EDITOR_SESSION_RESTORING,
    )
    .map(([, args]) => (args as { value: unknown }).value);
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetSessionStateForTests();
  __resetRestoreSentinelForTests();
  useEditorStore.setState({
    tabs: [],
    documentContentByPath: {},
    activeKey: null,
    revealRequest: null,
    restoreSafeMode: false,
  });
  useWorkspaceStore.setState({ state: null });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("restoreSession lazy loading", () => {
  it("only builds tabs: no FS_READ_* during restore, tabs deferred auto", async () => {
    stubBackend();
    await useEditorStore.getState().restoreSession();
    expect(readCalls()).toEqual([]);
    for (const path of SESSION.open.map((it) => it.path)) {
      expect(findFile(path).deferred).toBe(EDITOR_TAB_DEFERRED.AUTO);
      expect(findFile(path).loading).toBe(false);
    }
    expect(useEditorStore.getState().activeKey).toBe("/ws/b.md");
    expect(useEditorStore.getState().restoreSafeMode).toBe(false);
  });

  it("ensureLoaded reads one tab and leaves the others untouched", async () => {
    stubBackend();
    await useEditorStore.getState().restoreSession();
    await useEditorStore.getState().ensureLoaded("/ws/b.md");
    const loaded = findFile("/ws/b.md");
    expect(loaded.deferred).toBeNull();
    expect(loaded.content).toBe("content:/ws/b.md");
    expect(useEditorStore.getState().documentContentByPath["/ws/b.md"]).toBe("content:/ws/b.md");
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.FS_READ_TEXT, { path: "/ws/a.ts" });
    expect(findFile("/ws/a.ts").deferred).toBe(EDITOR_TAB_DEFERRED.AUTO);

    await useEditorStore.getState().ensureLoaded("/ws/pic.png");
    expect(findFile("/ws/pic.png").dataUrl).toBe("data:image/png;base64,x");
  });

  it("ensureLoaded is a no-op for already loaded tabs and dedupes concurrent calls", async () => {
    stubBackend();
    await useEditorStore.getState().restoreSession();
    await Promise.all([
      useEditorStore.getState().ensureLoaded("/ws/a.ts"),
      useEditorStore.getState().ensureLoaded("/ws/a.ts"),
    ]);
    await useEditorStore.getState().ensureLoaded("/ws/a.ts");
    const reads = readCalls().filter(([, args]) => (args as { path: string }).path === "/ws/a.ts");
    expect(reads).toHaveLength(1);
  });

  it("save is a no-op on a deferred tab (would otherwise write empty content)", async () => {
    stubBackend();
    await useEditorStore.getState().restoreSession();
    await useEditorStore.getState().save("/ws/a.ts");
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.FS_WRITE_TEXT, expect.anything());
  });

  it("openFile on an existing deferred tab triggers loading", async () => {
    stubBackend();
    await useEditorStore.getState().restoreSession();
    await useEditorStore.getState().openFile("/ws/a.ts");
    expect(useEditorStore.getState().activeKey).toBe("/ws/a.ts");
    expect(findFile("/ws/a.ts").content).toBe("content:/ws/a.ts");
    expect(findFile("/ws/a.ts").deferred).toBeNull();
  });

  it("reloadOpenFromDisk skips deferred tabs; reloadFromDisk loads them", async () => {
    stubBackend();
    await useEditorStore.getState().restoreSession();
    await useEditorStore.getState().ensureLoaded("/ws/b.md");
    invokeCmdMock.mockClear();

    await useEditorStore.getState().reloadOpenFromDisk();
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.FS_STAT, { path: "/ws/b.md" });
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.FS_STAT, { path: "/ws/a.ts" });
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.FS_STAT, { path: "/ws/pic.png" });
    expect(findFile("/ws/a.ts").deferred).toBe(EDITOR_TAB_DEFERRED.AUTO);

    await useEditorStore.getState().reloadFromDisk("/ws/a.ts");
    expect(findFile("/ws/a.ts").deferred).toBeNull();
    expect(findFile("/ws/a.ts").content).toBe("content:/ws/a.ts");
  });
});

describe("restoreSession crash sentinel", () => {
  it("writes the sentinel before any content load and clears it after the stable period", async () => {
    vi.useFakeTimers();
    stubBackend();
    await useEditorStore.getState().restoreSession();
    const writes = sentinelWrites();
    expect(writes).toHaveLength(1);
    expect(JSON.parse(writes[0] as string)).toEqual({
      startedAt: expect.any(Number),
      active: "/ws/b.md",
    });

    await useEditorStore.getState().ensureLoaded("/ws/b.md");
    const setIdx = invokeCmdMock.mock.calls.findIndex(([cmd]) => cmd === CMD.UI_PREF_SET);
    const firstRead = invokeCmdMock.mock.calls.findIndex(([cmd]) =>
      READ_CMDS.includes(cmd as string),
    );
    expect(setIdx).toBeGreaterThanOrEqual(0);
    expect(setIdx).toBeLessThan(firstRead);

    vi.advanceTimersByTime(EDITOR_RESTORE_STABLE_MS - 1);
    expect(sentinelWrites()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sentinelWrites()).toEqual([writes[0], EDITOR_RESTORE_SENTINEL_CLEARED]);
  });

  it("stale sentinel → safe mode: nothing read, every file tab manual, notice raised", async () => {
    vi.useFakeTimers();
    stubBackend({ sentinel: JSON.stringify({ startedAt: 1, active: "/ws/b.md" }) });
    await useEditorStore.getState().restoreSession();
    expect(readCalls()).toEqual([]);
    for (const path of SESSION.open.map((it) => it.path)) {
      expect(findFile(path).deferred).toBe(EDITOR_TAB_DEFERRED.MANUAL);
    }
    expect(useEditorStore.getState().restoreSafeMode).toBe(true);

    // 安全模式同样在稳定期后清哨兵，下次启动回到正常模式。
    vi.advanceTimersByTime(EDITOR_RESTORE_STABLE_MS);
    expect(sentinelWrites().at(-1)).toBe(EDITOR_RESTORE_SENTINEL_CLEARED);

    // 用户点「加载」后标签正常可用。
    await useEditorStore.getState().ensureLoaded("/ws/b.md");
    expect(findFile("/ws/b.md").deferred).toBeNull();
    expect(findFile("/ws/b.md").content).toBe("content:/ws/b.md");
    useEditorStore.getState().dismissRestoreSafeMode();
    expect(useEditorStore.getState().restoreSafeMode).toBe(false);
  });

  it("a cleared (empty) sentinel does not trigger safe mode", async () => {
    stubBackend({ sentinel: EDITOR_RESTORE_SENTINEL_CLEARED });
    await useEditorStore.getState().restoreSession();
    expect(findFile("/ws/a.ts").deferred).toBe(EDITOR_TAB_DEFERRED.AUTO);
    expect(useEditorStore.getState().restoreSafeMode).toBe(false);
  });

  it("sentinel read/write failures only warn and never block restore", async () => {
    stubBackend();
    const base = invokeCmdMock.getMockImplementation()!;
    invokeCmdMock.mockImplementation((cmd: string, args?: { key?: string }) => {
      if (args?.key === PREF_KEY_EDITOR_SESSION_RESTORING) {
        return Promise.reject(new Error("pref db locked"));
      }
      return base(cmd, args);
    });
    await useEditorStore.getState().restoreSession();
    expect(findFile("/ws/a.ts").deferred).toBe(EDITOR_TAB_DEFERRED.AUTO);
    expect(useEditorStore.getState().activeKey).toBe("/ws/b.md");
  });
});
