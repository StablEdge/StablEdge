import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import {
  SPLASH_DEMAND,
  SPLASH_STATUS_KEY,
  resetSplashDemandForTest,
  useSplashDemand,
  useSplashDemandState,
  type SplashDemandOptions,
} from "./splashDemand";

const NO_HOLD: SplashDemandOptions = { minHold: false, statusKey: SPLASH_STATUS_KEY.LOGOUT };

beforeEach(() => resetSplashDemandForTest());

describe("splashDemand", () => {
  it("默认要最短停留、用启动读屏句；撤销后保留最后一次的选项", () => {
    const state = renderHook(() => useSplashDemandState());
    const shell = renderHook(({ on }) => useSplashDemand(SPLASH_DEMAND.SHELL, on), {
      initialProps: { on: true },
    });
    expect(state.result.current).toEqual({
      active: true,
      minHold: true,
      statusKey: SPLASH_STATUS_KEY.STARTUP,
    });
    shell.rerender({ on: false });
    expect(state.result.current.active).toBe(false);
    expect(state.result.current.minHold).toBe(true);
  });

  it("只有不要停留的一处在等：minHold=false，读屏句跟它走，撤销后仍是 false", () => {
    const state = renderHook(() => useSplashDemandState());
    const logout = renderHook(({ on }) => useSplashDemand(SPLASH_DEMAND.LOGOUT, on, NO_HOLD), {
      initialProps: { on: true },
    });
    expect(state.result.current).toEqual({
      active: true,
      minHold: false,
      statusKey: SPLASH_STATUS_KEY.LOGOUT,
    });
    logout.rerender({ on: false });
    expect(state.result.current).toEqual({
      active: false,
      minHold: false,
      statusKey: SPLASH_STATUS_KEY.LOGOUT,
    });
  });

  it("几处同时在等：有一处要停留就停；读屏句取最后登记的", () => {
    const state = renderHook(() => useSplashDemandState());
    renderHook(() => useSplashDemand(SPLASH_DEMAND.LOGOUT, true, NO_HOLD));
    renderHook(() => useSplashDemand(SPLASH_DEMAND.SHELL, true));
    expect(state.result.current).toEqual({
      active: true,
      minHold: true,
      statusKey: SPLASH_STATUS_KEY.STARTUP,
    });
  });
});
