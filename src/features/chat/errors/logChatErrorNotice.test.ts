import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDabErrorDetail, decideDabError, LOCAL_ERROR_CODE } from "../../../entities/errors";
import { redactLogValue } from "../../../platform/log";
import type { ChatErrorNotice } from "../../../stores/chatState";
import {
  CHAT_ERROR_LOG_DEDUP_WINDOW_MS,
  CHAT_ERROR_LOG_MESSAGE_MAX_CHARS,
  CHAT_ERROR_LOG_TAG,
  createChatErrorNoticeLogger,
  toChatErrorNoticeLogEntry,
} from "./logChatErrorNotice";

const warn = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/log", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../platform/log")>();
  return { ...actual, logger: { ...actual.logger, warn } };
});

function notice(code: string, message = "boom", createdAt = 1): ChatErrorNotice {
  const detail = createDabErrorDetail(code, message, { retryable: true, requestId: "req-1" });
  return { detail, decision: decideDabError(detail), streamId: "stream-1", createdAt };
}

describe("logChatErrorNotice", () => {
  let clock = 0;
  let log: ReturnType<typeof createChatErrorNoticeLogger>;

  beforeEach(() => {
    warn.mockClear();
    clock = 1_000;
    log = createChatErrorNoticeLogger(() => clock);
  });

  it("logs the whitelisted fields for a new notice", () => {
    log({ t1: notice(LOCAL_ERROR_CODE.THREAD_SAVE_FAILED) }, {});
    expect(warn).toHaveBeenCalledWith(CHAT_ERROR_LOG_TAG, {
      threadId: "t1",
      code: LOCAL_ERROR_CODE.THREAD_SAVE_FAILED,
      known: true,
      retryable: true,
      requestId: "req-1",
      streamId: "stream-1",
      message: "boom",
    });
  });

  it("ignores unchanged and dismissed notices", () => {
    const same = notice("X");
    log({ t1: same }, {});
    log({ t1: same }, { t1: same });
    log({}, { t1: same });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("dedupes the same thread+code inside the window and logs again after it", () => {
    log({ t1: notice("X") }, {});
    clock += CHAT_ERROR_LOG_DEDUP_WINDOW_MS - 1;
    log({ t1: notice("X", "again", 2) }, {});
    expect(warn).toHaveBeenCalledTimes(1);

    log({ t1: notice("Y") }, {});
    log({ t2: notice("X") }, {});
    expect(warn).toHaveBeenCalledTimes(3);

    clock += CHAT_ERROR_LOG_DEDUP_WINDOW_MS;
    log({ t1: notice("X", "later", 3) }, {});
    expect(warn).toHaveBeenCalledTimes(4);
  });

  it("truncates long messages to the configured length", () => {
    const long = "a".repeat(CHAT_ERROR_LOG_MESSAGE_MAX_CHARS + 50);
    const entry = toChatErrorNoticeLogEntry("t1", notice("X", long));
    expect(entry.message.startsWith("a".repeat(CHAT_ERROR_LOG_MESSAGE_MAX_CHARS))).toBe(true);
    expect(entry.message.length).toBeLessThanOrEqual(CHAT_ERROR_LOG_MESSAGE_MAX_CHARS + 1);
    expect(toChatErrorNoticeLogEntry("t1", notice("X", "short")).message).toBe("short");
  });

  it("produces entries the logger redacts for home paths and secrets", () => {
    const entry = toChatErrorNoticeLogEntry(
      "t1",
      notice("X", String.raw`open C:\Users\alice\db.sqlite token=abc123 bob@example.com`),
    );
    const redacted = JSON.stringify(redactLogValue(entry));
    expect(redacted).not.toMatch(/alice|abc123|bob@example\.com/);
    expect(redacted).toContain("[USER]");
  });
});
