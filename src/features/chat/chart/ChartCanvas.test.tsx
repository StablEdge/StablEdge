import { act, render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChartRendererHandle } from "./chartRenderer";
import { validateChartSpec } from "./validateChartSpec";

const near = { value: false };
const mounts: { disposed: boolean; background?: string }[] = [];

vi.mock("../render-window/useNearViewport", () => ({ useNearViewport: () => near.value }));
vi.mock("./echartsRuntime", () => ({
  mountChart: () => {
    const entry: { disposed: boolean; background?: string } = { disposed: false };
    mounts.push(entry);
    return {
      setOption: vi.fn(),
      toPngDataUrl: (background: string) => {
        entry.background = background;
        return "data:image/png;base64,AA";
      },
      dispose: () => {
        entry.disposed = true;
      },
    };
  },
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const { ChartCanvas } = await import("./ChartCanvas");

const result = validateChartSpec({
  v: 1,
  type: "pie",
  columns: ["k", "n"],
  rows: [["a", 1]],
  x: "k",
  y: "n",
});
if (!result.ok) throw new Error(result.reason);
const spec = result.spec;

function view(onReady: (handle: ChartRendererHandle | null) => void) {
  return <ChartCanvas spec={spec} theme="light" size={{ height: 100 }} onReady={onReady} />;
}

describe("ChartCanvas 视口内才初始化", () => {
  beforeEach(() => {
    near.value = false;
    mounts.length = 0;
  });

  it("不在视口附近时不加载运行时；进入后初始化，离开后 dispose 并交回 null", async () => {
    const onReady = vi.fn();
    const { rerender } = render(view(onReady));
    await act(async () => {});
    expect(mounts).toHaveLength(0);

    near.value = true;
    rerender(view(onReady));
    await waitFor(() => expect(mounts).toHaveLength(1));
    const handle = onReady.mock.calls.at(-1)?.[0] as ChartRendererHandle;
    expect(handle.toPngDataUrl()).toBe("data:image/png;base64,AA");

    near.value = false;
    rerender(view(onReady));
    expect(mounts[0].disposed).toBe(true);
    expect(onReady).toHaveBeenLastCalledWith(null);
  });

  it("切换明暗时重建实例（配色从 CSS token 重新读取）", async () => {
    near.value = true;
    const onReady = vi.fn();
    const { rerender } = render(view(onReady));
    await waitFor(() => expect(mounts).toHaveLength(1));
    rerender(<ChartCanvas spec={spec} theme="dark" size={{ height: 100 }} onReady={onReady} />);
    await waitFor(() => expect(mounts).toHaveLength(2));
    expect(mounts[0].disposed).toBe(true);
  });
});
