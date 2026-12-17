import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const warn = vi.hoisted(() => vi.fn());
vi.mock("./log", () => ({ logger: { warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { notifySidecarHttpError, onSidecarHttpError } from "./sidecarErrorObserver";

const SAMPLE_ERROR = { status: 403, code: "SAMPLE_CODE" } as const;

describe("sidecarErrorObserver", () => {
  const cleanups: Array<() => void> = [];

  beforeEach(() => warn.mockClear());
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  it("通知全部监听器并原样返回同一个错误对象", () => {
    const first = vi.fn();
    const second = vi.fn();
    cleanups.push(onSidecarHttpError(first), onSidecarHttpError(second));

    const returned = notifySidecarHttpError(SAMPLE_ERROR);

    expect(returned).toBe(SAMPLE_ERROR);
    expect(first).toHaveBeenCalledWith(SAMPLE_ERROR);
    expect(second).toHaveBeenCalledWith(SAMPLE_ERROR);
  });

  it("取消订阅后不再收到通知", () => {
    const listener = vi.fn();
    const unsubscribe = onSidecarHttpError(listener);
    unsubscribe();

    notifySidecarHttpError(SAMPLE_ERROR);

    expect(listener).not.toHaveBeenCalled();
  });

  it("同一监听器重复注册只通知一次", () => {
    const listener = vi.fn();
    cleanups.push(onSidecarHttpError(listener), onSidecarHttpError(listener));

    notifySidecarHttpError(SAMPLE_ERROR);

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("监听器抛异常被吞掉并记 warn，其余监听器照常收到、原错误照常返回", () => {
    const after = vi.fn();
    cleanups.push(
      onSidecarHttpError(() => {
        throw new Error("listener boom");
      }),
      onSidecarHttpError(after),
    );

    let returned: unknown;
    expect(() => {
      returned = notifySidecarHttpError(SAMPLE_ERROR);
    }).not.toThrow();

    expect(returned).toBe(SAMPLE_ERROR);
    expect(after).toHaveBeenCalledWith(SAMPLE_ERROR);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("没有监听器时直接返回", () => {
    expect(notifySidecarHttpError(SAMPLE_ERROR)).toBe(SAMPLE_ERROR);
    expect(warn).not.toHaveBeenCalled();
  });
});
