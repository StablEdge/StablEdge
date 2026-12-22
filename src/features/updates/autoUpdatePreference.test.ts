// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { STORAGE_KEY } from "../../platform/storage";
import {
  isAutoUpdateEnabled,
  isBackgroundUpdateSupported,
  setAutoUpdateEnabled,
  subscribeAutoUpdatePreference,
} from "./autoUpdatePreference";

const KEY = STORAGE_KEY.SE_AUTO_UPDATE_V1;

describe("autoUpdatePreference", () => {
  beforeEach(() => {
    localStorage.removeItem(KEY);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("后台下载只在非 macOS 上支持（宿主 update_staging 只实现了 Windows）", () => {
    expect(isBackgroundUpdateSupported(false)).toBe(true);
    expect(isBackgroundUpdateSupported(true)).toBe(false);
  });

  it("没设置过时默认开启", () => {
    expect(isAutoUpdateEnabled()).toBe(true);
  });

  it("关闭后读到关闭，重新打开后读到开启", () => {
    expect(setAutoUpdateEnabled(false)).toBe(true);
    expect(isAutoUpdateEnabled()).toBe(false);
    expect(localStorage.getItem(KEY)).toBe("0");

    expect(setAutoUpdateEnabled(true)).toBe(true);
    expect(isAutoUpdateEnabled()).toBe(true);
    expect(localStorage.getItem(KEY)).toBe("1");
  });

  it("存储读不到时按关闭处理，不擅自后台下载", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("storage unavailable");
    });

    expect(isAutoUpdateEnabled()).toBe(false);
  });

  it("写入失败时返回 false，原值不变", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota exceeded");
    });

    expect(setAutoUpdateEnabled(false)).toBe(false);
    expect(isAutoUpdateEnabled()).toBe(true);
  });
});

describe("subscribeAutoUpdatePreference", () => {
  beforeEach(() => {
    localStorage.removeItem(KEY);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("本窗口改开关：写入成功后立刻通知，通知时已经能读到新值", () => {
    const seen: boolean[] = [];
    const unsubscribe = subscribeAutoUpdatePreference(() => seen.push(isAutoUpdateEnabled()));

    setAutoUpdateEnabled(false);
    setAutoUpdateEnabled(true);

    expect(seen).toEqual([false, true]);
    unsubscribe();
  });

  it("写入失败不通知", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeAutoUpdatePreference(listener);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota exceeded");
    });

    setAutoUpdateEnabled(false);

    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });

  it("别的窗口改开关：经 storage 事件通知；别的键变化不通知，整个存储被清空要通知", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeAutoUpdatePreference(listener);

    window.dispatchEvent(new StorageEvent("storage", { key: "some_other_key" }));
    expect(listener).not.toHaveBeenCalled();

    window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
    expect(listener).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new StorageEvent("storage", { key: null }));
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it("取消订阅后两条路都不再通知", () => {
    const listener = vi.fn();
    subscribeAutoUpdatePreference(listener)();

    setAutoUpdateEnabled(false);
    window.dispatchEvent(new StorageEvent("storage", { key: KEY }));

    expect(listener).not.toHaveBeenCalled();
  });
});
