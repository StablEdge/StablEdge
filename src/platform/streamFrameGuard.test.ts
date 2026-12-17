import { beforeEach, describe, expect, it, vi } from "vitest";

const warn = vi.hoisted(() => vi.fn());
vi.mock("./log", () => ({ logger: { warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import {
  LOG_ID_PREFIX_CHARS,
  idPrefix,
  isForeignThreadFrame,
  rejectForeignThreadFrame,
} from "./streamFrameGuard";

describe("streamFrameGuard", () => {
  beforeEach(() => warn.mockClear());

  it("passes frames without stream_thread_id", () => {
    expect(isForeignThreadFrame({ type: "token", stream_id: "s" }, "thread-a")).toBe(false);
    expect(rejectForeignThreadFrame({ type: "token" }, "thread-a", "chat")).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it("passes matching thread and ignores sidecar thread_id", () => {
    const frame = { type: "recoverable_model_failure", thread_id: "child", stream_thread_id: "a" };
    expect(rejectForeignThreadFrame(frame, "a", "chat")).toBe(false);
  });

  it("rejects mismatched thread and warns with prefixes only", () => {
    const longThread = `thread-${"x".repeat(40)}`;
    const frame = { type: "token", stream_id: `stream-${"y".repeat(40)}`, stream_thread_id: "b" };
    expect(rejectForeignThreadFrame(frame, longThread, "chat")).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0][0]);
    expect(message).toContain("[stream:guard]");
    expect(message).not.toContain(longThread);
    expect(message).toContain(longThread.slice(0, LOG_ID_PREFIX_CHARS));
  });

  it("idPrefix tolerates non-string", () => {
    expect(idPrefix(undefined)).toBe("");
    expect(idPrefix("abc")).toBe("abc");
  });
});
