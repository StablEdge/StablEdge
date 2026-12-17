import { beforeEach, describe, expect, it, vi } from "vitest";

const appWindow = vi.hoisted(() => ({
  isMaximized: vi.fn(),
  isFullscreen: vi.fn(),
  scaleFactor: vi.fn(),
  setMinSize: vi.fn(),
  innerSize: vi.fn(),
  setSize: vi.fn(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => appWindow,
}));

vi.mock("@tauri-apps/api/dpi", () => ({
  LogicalSize: class LogicalSize {
    constructor(
      readonly width: number,
      readonly height: number,
    ) {}
  },
}));

import { ensureMainWindowMinSize, setMainWindowSizingSuspended } from "./windowSize";

describe("windowSize", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setMainWindowSizingSuspended(false);
    appWindow.isMaximized.mockResolvedValue(false);
    appWindow.isFullscreen.mockResolvedValue(false);
    appWindow.scaleFactor.mockResolvedValue(1);
    appWindow.setMinSize.mockResolvedValue(undefined);
    appWindow.innerSize.mockResolvedValue({ width: 800, height: 600 });
    appWindow.setSize.mockResolvedValue(undefined);
  });

  it("暂停后使尚未落地的主界面尺寸任务失效", async () => {
    let resolveMaximized!: (value: boolean) => void;
    appWindow.isMaximized.mockReturnValue(
      new Promise<boolean>((resolve) => {
        resolveMaximized = resolve;
      }),
    );

    const task = ensureMainWindowMinSize(1200, 800);
    setMainWindowSizingSuspended(true);
    resolveMaximized(false);
    await task;

    expect(appWindow.isFullscreen).not.toHaveBeenCalled();
    expect(appWindow.setMinSize).not.toHaveBeenCalled();
    setMainWindowSizingSuspended(false);
  });

  it("暂停发生在 setMinSize 期间时不再继续放大窗口", async () => {
    let finishSetMinSize!: () => void;
    appWindow.setMinSize.mockReturnValue(
      new Promise<void>((resolve) => {
        finishSetMinSize = resolve;
      }),
    );

    const task = ensureMainWindowMinSize(1200, 800);
    await vi.waitFor(() => expect(appWindow.setMinSize).toHaveBeenCalledOnce());
    setMainWindowSizingSuspended(true);
    finishSetMinSize();
    await task;

    expect(appWindow.innerSize).not.toHaveBeenCalled();
    expect(appWindow.setSize).not.toHaveBeenCalled();
    setMainWindowSizingSuspended(false);
  });

  it("最大化发生在初次检查后时不再写入最小尺寸", async () => {
    appWindow.isMaximized.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    await ensureMainWindowMinSize(1200, 800);

    expect(appWindow.setMinSize).not.toHaveBeenCalled();
    expect(appWindow.setSize).not.toHaveBeenCalled();
  });

  it("最大化发生在 setMinSize 后时不再覆盖窗口实际尺寸", async () => {
    appWindow.isMaximized
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    await ensureMainWindowMinSize(1200, 800);

    expect(appWindow.setMinSize).toHaveBeenCalledOnce();
    expect(appWindow.innerSize).not.toHaveBeenCalled();
    expect(appWindow.setSize).not.toHaveBeenCalled();
  });
});
