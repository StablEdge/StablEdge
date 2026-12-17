/**
 * 场景计数（0.4.5 止血 b，前端侧）：编辑器开着 30 个文件，统计磁盘同步打到宿主的 stat 次数。
 * - focus-20：来回切窗口 20 次（间隔长于聚焦防抖、短于修复后的聚焦节流间隔）；
 * - fswatch-open-file-50：监听连发 50 批，每批只改了其中一个打开的文件；
 * - fswatch-terminal-log-50：监听连发 50 批，每批只是终端日志追加（不在任何标签里）。
 *
 * 只用基线已有的导出（`useFocusRefresh` / `notifyDiskChanged` / 编辑器 store），可以原样拣到
 * 基线 45a89e43c 上跑：断言是修复后的上限，基线上会失败，但 `[b5-metric]` 行照样打印。运行：
 * `npx vitest run src/features/perf-metrics/b5DiskSyncMetrics.test.tsx`
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";

const mocks = vi.hoisted(() => ({ invokeCmd: vi.fn() }));

vi.mock("../../platform/invoke", () => ({
  invokeCmd: mocks.invokeCmd,
  CommandError: { is: () => false },
}));
vi.mock("../../stores/localPreviewReload", () => ({
  reloadChangedLocalPreviews: vi.fn(async () => 0),
}));
vi.mock("../editor/disk-sync/inlinePreviewRegistry", () => ({
  refreshInlinePreviews: vi.fn(async () => 0),
}));

import { useFocusRefresh } from "../../components/Layout/projectFiles/useFocusRefresh";
import { logger } from "../../platform/log";
import { __resetSessionStateForTests } from "../../stores/editorPersistence";
import { resetLoadRecheckForTest } from "../../stores/editorLoadRecheck";
import { useEditorStore } from "../../stores/editorStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import {
  DISK_SYNC_SOURCE,
  notifyDiskChanged,
  resetDiskSyncForTest,
} from "../editor/disk-sync/diskSync";

const OPEN_TABS = 30;
const FOCUS_EVENTS = 20;
/** 两次聚焦的间隔：长于 `useFocusRefresh` 的 400ms 防抖，短于修复后的 2s 聚焦节流。 */
const FOCUS_GAP_MS = 500;
/** 修复后的聚焦节流间隔（`FOCUS_DISK_SYNC_MIN_INTERVAL_MS`，基线没有这个常量，这里按值写）。 */
const FIXED_FOCUS_INTERVAL_MS = 2_000;
const WATCH_BATCHES = 50;
const ROOT = "D:\\ws";
const TERMINAL_LOG = `${ROOT}\\.stabledge\\.cache\\terminal_log\\term-1.txt`;
const FOCUS_LOG_RE = /^\[disk-sync\] source=\S*focus/;
/** 磁盘桩：所有文件都是这段正文、修改时间不变（核对只 stat 不重读）。 */
const DISK_TEXT = "v1";

/** `logger.info` 的间谍：每批磁盘同步记一行，按来源数全量核对次数。 */
let info: { mock: { calls: unknown[][] }; mockRestore: () => void };

const tabs = Array.from({ length: OPEN_TABS }, (_, index) => `${ROOT}\\src\\file-${index}.ts`);

function stubDisk(): void {
  mocks.invokeCmd.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.FS_STAT) return { size: DISK_TEXT.length, is_file: true, modified_ms: 1 };
    if (cmd === CMD.FS_READ_TEXT) return DISK_TEXT;
    return undefined;
  });
}

function statCalls(): number {
  return mocks.invokeCmd.mock.calls.filter(([cmd]) => cmd === CMD.FS_STAT).length;
}

function focusChecks(): number {
  return info.mock.calls.filter(([line]) => FOCUS_LOG_RE.test(String(line))).length;
}

function metric(scenario: string, name: string, value: number): void {
  console.info(`[b5-metric] ${scenario} ${name}=${value}`);
}

beforeEach(async () => {
  vi.clearAllMocks();
  __resetSessionStateForTests();
  resetLoadRecheckForTest();
  resetDiskSyncForTest();
  stubDisk();
  useEditorStore.setState({
    tabs: [],
    documentContentByPath: {},
    activeKey: null,
    errorsByPath: {},
    warningsByPath: {},
    revealRequest: null,
  });
  useWorkspaceStore.setState({ state: null });
  for (const path of tabs) await useEditorStore.getState().openFile(path);
  mocks.invokeCmd.mockClear();
  info = vi.spyOn(logger, "info");
});

afterEach(() => {
  info.mockRestore();
  vi.useRealTimers();
});

describe("[b5-metric] 磁盘同步", () => {
  it("focus-20：来回切窗口 20 次，全量核对次数按节流间隔封顶", async () => {
    vi.useFakeTimers();
    const panel = { current: document.createElement("div") };
    renderHook(() => useFocusRefresh(panel, () => undefined));
    for (let i = 0; i < FOCUS_EVENTS; i += 1) {
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("focus"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(FOCUS_GAP_MS);
      });
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FIXED_FOCUS_INTERVAL_MS * 2);
    });
    const checks = focusChecks();
    const stats = statCalls();
    metric("focus-20", "full_checks", checks);
    metric("focus-20", "fs_stat_ipc", stats);
    const bound = Math.ceil((FOCUS_EVENTS * FOCUS_GAP_MS) / FIXED_FOCUS_INTERVAL_MS) + 1;
    expect(checks).toBeGreaterThan(0);
    expect(checks).toBeLessThanOrEqual(bound);
    expect(stats).toBeLessThanOrEqual(bound * OPEN_TABS);
  });

  it("fswatch-open-file-50：每批只改一个打开的文件，只 stat 那一个标签", async () => {
    for (let i = 0; i < WATCH_BATCHES; i += 1) {
      await notifyDiskChanged([tabs[i % OPEN_TABS] ?? ""], DISK_SYNC_SOURCE.FS_WATCH);
    }
    const stats = statCalls();
    metric("fswatch-open-file-50", "fs_stat_ipc", stats);
    expect(stats).toBeLessThanOrEqual(WATCH_BATCHES);
  });

  it("fswatch-terminal-log-50：终端日志追加不 stat 任何标签", async () => {
    for (let i = 0; i < WATCH_BATCHES; i += 1) {
      await notifyDiskChanged([TERMINAL_LOG], DISK_SYNC_SOURCE.FS_WATCH);
    }
    const stats = statCalls();
    metric("fswatch-terminal-log-50", "fs_stat_ipc", stats);
    expect(stats).toBe(0);
  });
});
