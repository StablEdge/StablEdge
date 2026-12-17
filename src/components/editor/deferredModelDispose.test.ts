import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { disposeModelsLater, MINI_MODEL_DISPOSE_GRACE_MS } from "./deferredModelDispose";

function fakeModel(disposed = false) {
  return { dispose: vi.fn(), isDisposed: () => disposed };
}

describe("disposeModelsLater", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("宽限期内不释放，到期后释放", () => {
    const model = fakeModel();
    disposeModelsLater([model]);
    vi.advanceTimersByTime(MINI_MODEL_DISPOSE_GRACE_MS - 1);
    expect(model.dispose).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(model.dispose).toHaveBeenCalledTimes(1);
  });

  it("已被别处释放的 model 不重复释放", () => {
    const gone = fakeModel(true);
    const alive = fakeModel();
    disposeModelsLater([gone, alive]);
    vi.advanceTimersByTime(MINI_MODEL_DISPOSE_GRACE_MS);
    expect(gone.dispose).not.toHaveBeenCalled();
    expect(alive.dispose).toHaveBeenCalledTimes(1);
  });

  it("单个释放抛错不影响其余", () => {
    const broken = {
      dispose: vi.fn(() => {
        throw new Error("boom");
      }),
    };
    const alive = fakeModel();
    disposeModelsLater([broken, alive]);
    vi.advanceTimersByTime(MINI_MODEL_DISPOSE_GRACE_MS);
    expect(alive.dispose).toHaveBeenCalledTimes(1);
  });
});
