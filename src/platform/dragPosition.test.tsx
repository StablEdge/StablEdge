import { afterEach, describe, expect, it, vi } from "vitest";
import { elementFromTauriDropPosition } from "./dragPosition";

function setup(platform: string, dpr: number) {
  vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
  vi.stubGlobal("devicePixelRatio", dpr);
  const hit = vi.fn(() => null);
  document.elementFromPoint = hit;
  return hit;
}

describe("elementFromTauriDropPosition", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("Windows 坐标是物理像素，按 DPR 换算", () => {
    const hit = setup("Win32", 1.25);
    elementFromTauriDropPosition({ x: 1000, y: 500 });
    expect(hit).toHaveBeenCalledWith(800, 400);
  });

  it("macOS 坐标已是逻辑像素，Retina 上也不再除以 DPR", () => {
    const hit = setup("MacIntel", 2);
    elementFromTauriDropPosition({ x: 1000, y: 500 });
    expect(hit).toHaveBeenCalledWith(1000, 500);
  });

  it("没有坐标时不命中", () => {
    expect(elementFromTauriDropPosition(undefined)).toBeNull();
  });
});
