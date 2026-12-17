import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  onMoved: vi.fn(),
  onResized: vi.fn(),
  onScaleChanged: vi.fn(),
  unlistenMoved: vi.fn(),
  unlistenResized: vi.fn(),
  unlistenScaleChanged: vi.fn(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onMoved: mocks.onMoved,
    onResized: mocks.onResized,
    onScaleChanged: mocks.onScaleChanged,
  }),
}));

import { subscribeMainWindowGeometryChanges } from "./windowGeometryEvents";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.onMoved.mockResolvedValue(mocks.unlistenMoved);
  mocks.onResized.mockResolvedValue(mocks.unlistenResized);
  mocks.onScaleChanged.mockResolvedValue(mocks.unlistenScaleChanged);
});

describe("subscribeMainWindowGeometryChanges", () => {
  it("同时覆盖移动、缩放和跨屏 DPI 变化并统一释放", async () => {
    const listener = vi.fn();
    const unlisten = await subscribeMainWindowGeometryChanges(listener);

    expect(mocks.onMoved).toHaveBeenCalledWith(listener);
    expect(mocks.onResized).toHaveBeenCalledWith(listener);
    expect(mocks.onScaleChanged).toHaveBeenCalledWith(listener);

    unlisten();
    expect(mocks.unlistenMoved).toHaveBeenCalledOnce();
    expect(mocks.unlistenResized).toHaveBeenCalledOnce();
    expect(mocks.unlistenScaleChanged).toHaveBeenCalledOnce();
  });
});
