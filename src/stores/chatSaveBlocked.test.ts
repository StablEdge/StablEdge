import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../platform/log";
import {
  clearBlockedSaveLog,
  onThreadSaveBlocked,
  reportBlockedPartialSave,
  resetBlockedSaveLog,
} from "./chatSaveBlocked";

describe("blocked partial save 上报", () => {
  beforeEach(() => {
    resetBlockedSaveLog();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("日志每个对话只记一次，订阅方每次都收到", () => {
    const errorSpy = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    const listener = vi.fn();
    const unsubscribe = onThreadSaveBlocked(listener);

    reportBlockedPartialSave("t1");
    reportBlockedPartialSave("t1");
    reportBlockedPartialSave("t2");
    unsubscribe();
    reportBlockedPartialSave("t2");

    expect(errorSpy).toHaveBeenCalledTimes(2);
    expect(listener.mock.calls).toEqual([["t1"], ["t1"], ["t2"]]);
  });

  it("保存放行过一次后再被拦，重新记一次", () => {
    const errorSpy = vi.spyOn(logger, "error").mockImplementation(() => undefined);

    reportBlockedPartialSave("t1");
    clearBlockedSaveLog("t1");
    reportBlockedPartialSave("t1");
    reportBlockedPartialSave("t1");

    expect(errorSpy).toHaveBeenCalledTimes(2);
  });
});
