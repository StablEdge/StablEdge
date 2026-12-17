/**
 * 卸载期释放不得炸窗口。
 *
 * 用户实际看到的是整片工作区变成"窗口渲染异常 / Encountered errors while disposing of
 * store"——那是 Monaco `DisposableStore` 的聚合异常，在 effect cleanup 里抛出时子树内部
 * 的 ErrorBoundary 已在卸载中接不住，只能冒到 `WindowErrorBoundary`。
 */
import { describe, expect, it, vi } from "vitest";
import { safeDispose, safeDisposeAll } from "./safeDispose";

const warn = vi.hoisted(() => vi.fn());
vi.mock("../../platform/log", () => ({
  logger: { warn, error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

describe("safeDisposeAll", () => {
  it("单个抛错不冒出去，且后续仍被释放", () => {
    const order: string[] = [];
    const boom = {
      dispose: () => {
        order.push("boom");
        throw new Error("Encountered errors while disposing of store");
      },
    };
    const ok = { dispose: () => void order.push("ok") };

    expect(() => safeDisposeAll([boom, ok])).not.toThrow();
    expect(order).toEqual(["boom", "ok"]);
    expect(warn).toHaveBeenCalled();
  });

  it("跳过 null（可选 ref 直接传入）", () => {
    const ok = vi.fn();
    expect(() => safeDisposeAll([null, { dispose: ok }])).not.toThrow();
    expect(ok).toHaveBeenCalledTimes(1);
  });

  it("safeDispose 容忍 null / undefined 与抛错", () => {
    expect(() => safeDispose(null)).not.toThrow();
    expect(() => safeDispose(undefined)).not.toThrow();
    expect(() =>
      safeDispose({
        dispose: () => {
          throw new Error("nope");
        },
      }),
    ).not.toThrow();
  });
});
