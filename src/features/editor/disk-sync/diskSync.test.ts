/**
 * 磁盘同步统一入口（根因 C / P）：三项调用、批次合并、日志字段。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  reloadOpenFromDisk: vi.fn(),
  reloadChangedLocalPreviews: vi.fn(),
  refreshInlinePreviews: vi.fn(),
  info: vi.fn(),
}));

vi.mock("../../../stores/editorStore", () => ({
  useEditorStore: { getState: () => ({ reloadOpenFromDisk: mocks.reloadOpenFromDisk }) },
}));
vi.mock("../../../stores/localPreviewReload", () => ({
  reloadChangedLocalPreviews: mocks.reloadChangedLocalPreviews,
}));
vi.mock("./inlinePreviewRegistry", () => ({
  refreshInlinePreviews: mocks.refreshInlinePreviews,
}));
vi.mock("../../../platform/log", () => ({
  logger: { info: mocks.info, warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { DISK_SYNC_SOURCE, notifyDiskChanged, resetDiskSyncForTest } from "./diskSync";
import { requestDiskSync } from "./diskSyncBus";

beforeEach(() => {
  resetDiskSyncForTest();
  vi.clearAllMocks();
  mocks.reloadOpenFromDisk.mockResolvedValue(2);
  mocks.reloadChangedLocalPreviews.mockResolvedValue(1);
  mocks.refreshInlinePreviews.mockResolvedValue(0);
});

describe("notifyDiskChanged", () => {
  it("一批依次调用编辑器重载、本地预览重载、内嵌预览刷新", async () => {
    await notifyDiskChanged(["D:\\ws\\a.css"], DISK_SYNC_SOURCE.SAVE);
    expect(mocks.reloadOpenFromDisk).toHaveBeenCalledTimes(1);
    expect(mocks.reloadChangedLocalPreviews).toHaveBeenCalledWith(["D:\\ws\\a.css"]);
    expect(mocks.refreshInlinePreviews).toHaveBeenCalledWith(["D:\\ws\\a.css"]);
  });

  it("日志带来源、路径数与三项计数，不含路径", async () => {
    await notifyDiskChanged(["D:\\secret\\a.html", "D:\\secret\\b.css"], DISK_SYNC_SOURCE.SUBAGENT);
    expect(mocks.info).toHaveBeenCalledWith(
      "[disk-sync] source=subagent paths=2 editors=2 browsers=1 inline=0",
    );
    await notifyDiskChanged(null, DISK_SYNC_SOURCE.FOCUS);
    expect(mocks.info).toHaveBeenLastCalledWith(
      "[disk-sync] source=focus paths=all editors=2 browsers=1 inline=0",
    );
    expect(String(mocks.info.mock.calls[0]?.[0])).not.toContain("secret");
  });

  it("运行期间到达的请求合并成一次尾随批次；路径未知者整批按全量", async () => {
    let release: (n: number) => void = () => undefined;
    mocks.reloadOpenFromDisk.mockImplementationOnce(
      () => new Promise<number>((resolve) => (release = resolve)),
    );
    const first = notifyDiskChanged(["a.html"], DISK_SYNC_SOURCE.FS_WATCH);
    const second = notifyDiskChanged(["b.css"], DISK_SYNC_SOURCE.FS_WATCH);
    const third = notifyDiskChanged(null, DISK_SYNC_SOURCE.TURN_END);
    expect(mocks.reloadOpenFromDisk).toHaveBeenCalledTimes(1);
    release(0);
    await Promise.all([first, second, third]);
    expect(mocks.reloadOpenFromDisk).toHaveBeenCalledTimes(2);
    expect(mocks.reloadChangedLocalPreviews).toHaveBeenNthCalledWith(1, ["a.html"]);
    expect(mocks.reloadChangedLocalPreviews).toHaveBeenNthCalledWith(2, null);
    expect(mocks.info).toHaveBeenLastCalledWith(
      expect.stringContaining("source=fs-watch+turn-end"),
    );
  });

  it("尾随批次合并去重路径", async () => {
    let release: (n: number) => void = () => undefined;
    mocks.reloadOpenFromDisk.mockImplementationOnce(
      () => new Promise<number>((resolve) => (release = resolve)),
    );
    const first = notifyDiskChanged(["x"], DISK_SYNC_SOURCE.TOOL_RESULT);
    const tail = [
      notifyDiskChanged(["a", " a "], DISK_SYNC_SOURCE.TOOL_RESULT),
      notifyDiskChanged(["b"], DISK_SYNC_SOURCE.TOOL_RESULT),
    ];
    release(0);
    await Promise.all([first, ...tail]);
    expect(mocks.reloadChangedLocalPreviews).toHaveBeenLastCalledWith(["a", "b"]);
  });

  it("单项失败不影响其它两项，也不卡住后续批次", async () => {
    mocks.reloadOpenFromDisk.mockRejectedValueOnce(new Error("boom"));
    await notifyDiskChanged(null, DISK_SYNC_SOURCE.FOCUS);
    expect(mocks.reloadChangedLocalPreviews).toHaveBeenCalledTimes(1);
    expect(mocks.info).toHaveBeenLastCalledWith(expect.stringContaining("editors=0"));
    await notifyDiskChanged(null, DISK_SYNC_SOURCE.FOCUS);
    expect(mocks.reloadOpenFromDisk).toHaveBeenCalledTimes(2);
  });

  it("模块加载后 store 侧的转发层指向 notifyDiskChanged", async () => {
    await requestDiskSync(["s.css"], DISK_SYNC_SOURCE.SAVE);
    expect(mocks.refreshInlinePreviews).toHaveBeenCalledWith(["s.css"]);
  });
});
