import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  cancelTurnCompletion,
  deferTurnCompletion,
  flushTurnCompletion,
  resetTurnCompletionForTests,
  setTurnCompletionIdleWatcher,
} from "./turnCompletionNotice";

describe("turnCompletionNotice", () => {
  beforeEach(() => resetTurnCompletionForTests());

  it("没有轮询器时立即发，不让通知丢失", () => {
    const notify = vi.fn();
    deferTurnCompletion("t1", notify);
    expect(notify).toHaveBeenCalledOnce();
  });

  it("有轮询器时挂起并请它看一眼，flush 才发且只发一次", () => {
    const watcher = vi.fn();
    setTurnCompletionIdleWatcher(watcher);
    const notify = vi.fn();
    deferTurnCompletion("t1", notify);
    expect(watcher).toHaveBeenCalledWith("t1");
    expect(notify).not.toHaveBeenCalled();
    flushTurnCompletion("t1");
    flushTurnCompletion("t1");
    expect(notify).toHaveBeenCalledOnce();
  });

  it("后登记的一轮顶替先前挂起的通知", () => {
    setTurnCompletionIdleWatcher(vi.fn());
    const first = vi.fn();
    const last = vi.fn();
    deferTurnCompletion("t1", first);
    deferTurnCompletion("t1", last);
    flushTurnCompletion("t1");
    expect(first).not.toHaveBeenCalled();
    expect(last).toHaveBeenCalledOnce();
  });

  it("取消后 flush 不发", () => {
    setTurnCompletionIdleWatcher(vi.fn());
    const notify = vi.fn();
    deferTurnCompletion("t1", notify);
    cancelTurnCompletion("t1");
    flushTurnCompletion("t1");
    expect(notify).not.toHaveBeenCalled();
  });
});
