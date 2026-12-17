import { afterEach, describe, expect, it, vi } from "vitest";
import {
  REACT_PERF_TRACKS_PROBE_METHOD,
  VITE_ENV_FLAG_ON,
  VITE_ENV_REACT_PERF_TRACKS,
} from "./constants";
import { disableReactPerfTracks } from "./disableReactPerfTracks";

function probeType(target: object): string {
  return typeof Reflect.get(target, REACT_PERF_TRACKS_PROBE_METHOD);
}

describe("disableReactPerfTracks", () => {
  it("DEV 下把 console.timeStamp 遮成非函数，恢复后还原原函数", () => {
    const timeStamp = vi.fn();
    const target = { timeStamp };

    const restore = disableReactPerfTracks({ isDev: true, env: {}, target });
    expect(restore).toBeTypeOf("function");
    expect(probeType(target)).not.toBe("function");

    restore?.();
    expect(target.timeStamp).toBe(timeStamp);
  });

  it("开关取其他值时照样关闭", () => {
    const target = { timeStamp: vi.fn() };
    const env = { [VITE_ENV_REACT_PERF_TRACKS]: "0" };

    expect(disableReactPerfTracks({ isDev: true, env, target })).toBeTypeOf("function");
    expect(probeType(target)).not.toBe("function");
  });

  it("开关打开时不动 console", () => {
    const timeStamp = vi.fn();
    const target = { timeStamp };
    const env = { [VITE_ENV_REACT_PERF_TRACKS]: VITE_ENV_FLAG_ON };

    expect(disableReactPerfTracks({ isDev: true, env, target })).toBeNull();
    expect(target.timeStamp).toBe(timeStamp);
  });

  it("非 DEV 不动 console", () => {
    const timeStamp = vi.fn();
    const target = { timeStamp };

    expect(disableReactPerfTracks({ isDev: false, env: {}, target })).toBeNull();
    expect(target.timeStamp).toBe(timeStamp);
  });

  it("方法继承自原型时，恢复后删掉遮挡、露出原方法", () => {
    const timeStamp = vi.fn();
    const target: object = Object.create({ timeStamp }) as object;

    const restore = disableReactPerfTracks({ isDev: true, env: {}, target });
    expect(probeType(target)).not.toBe("function");

    restore?.();
    const own = Object.getOwnPropertyDescriptor(target, REACT_PERF_TRACKS_PROBE_METHOD);
    expect(own).toBeUndefined();
    expect(Reflect.get(target, REACT_PERF_TRACKS_PROBE_METHOD)).toBe(timeStamp);
  });

  it("属性不可配置时不动", () => {
    const timeStamp = vi.fn();
    const target = {};
    Object.defineProperty(target, REACT_PERF_TRACKS_PROBE_METHOD, { value: timeStamp });

    expect(disableReactPerfTracks({ isDev: true, env: {}, target })).toBeNull();
    expect(Reflect.get(target, REACT_PERF_TRACKS_PROBE_METHOD)).toBe(timeStamp);
  });
});

describe("disableReactPerfTracksEarly", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("DEV 下模块一求值就遮掉全局 console.timeStamp", async () => {
    const original = Object.getOwnPropertyDescriptor(console, REACT_PERF_TRACKS_PROBE_METHOD);
    Object.defineProperty(console, REACT_PERF_TRACKS_PROBE_METHOD, {
      value: vi.fn(),
      configurable: true,
      writable: true,
    });
    vi.stubEnv(VITE_ENV_REACT_PERF_TRACKS, "");
    vi.resetModules();
    try {
      await import("./disableReactPerfTracksEarly");
      expect(probeType(console)).not.toBe("function");
    } finally {
      if (original) Object.defineProperty(console, REACT_PERF_TRACKS_PROBE_METHOD, original);
      else Reflect.deleteProperty(console, REACT_PERF_TRACKS_PROBE_METHOD);
    }
  });
});
