import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDabErrorDetail, decideDabError, LOCAL_ERROR_CODE } from "../../../entities/errors";
import { createChatErrorNotice, NO_STREAM_ID, withErrorNotice } from "./errorNoticeFactory";
import { ERROR_REPORT_KEYS, formatErrorReportText } from "./errorReport";
import { resetErrorReportAppContextForTest } from "./errorReportContext";
import { resolveNoticeReport, resolveNoticeReportText } from "./noticeReportText";

const getAppVersionInfo = vi.hoisted(() => vi.fn());
vi.mock("../../../api/appInfo", () => ({ getAppVersionInfo }));
vi.mock("../../../stores/modelStore", () => ({
  useModelStore: { getState: () => ({ modelByThread: { "thread-1": "m-pinned" } }) },
  resolveThreadModelKey: (state: { modelByThread: Record<string, string> }, id: string) =>
    state.modelByThread[id] ?? "",
}));

const CREATED_AT = Date.UTC(2026, 9, 23, 8, 0, 0);

beforeEach(() => {
  resetErrorReportAppContextForTest();
  getAppVersionInfo.mockReset();
  getAppVersionInfo.mockResolvedValue({ version: "1.2.3", build_unix: 0, platform: "windows" });
});

describe("createChatErrorNotice", () => {
  it("freezes a report keyed by the copy-detail rows", () => {
    const detail = {
      ...createDabErrorDetail("SOMETHING_NEW", "upstream said no", { retryable: true }),
      requestId: "req-1",
      upstreamHttpStatus: 502,
    };
    const notice = createChatErrorNotice({
      threadId: "thread-1",
      detail,
      streamId: "stream-9",
      createdAt: CREATED_AT,
    });

    expect(notice.decision.known).toBe(false);
    expect(notice.report).toEqual({
      time: "2026-10-23T08:00:00.000Z",
      thread: "thread-1",
      stream: "stream-9",
      model: "m-pinned",
      code: "SOMETHING_NEW",
      known: false,
      message: "upstream said no",
      retryable: true,
      request_id: "req-1",
      upstream_http_status: 502,
    });
    for (const key of Object.keys(notice.report ?? {})) {
      expect(ERROR_REPORT_KEYS).toContain(key);
    }
  });

  it("redacts credentials and home paths once inside the factory", () => {
    const detail = createDabErrorDetail(
      LOCAL_ERROR_CODE.THREAD_SAVE_FAILED,
      "open C:\\Users\\alice\\db failed, Bearer abcdefghijklmnop, mail bob@example.com",
      { retryable: false },
    );
    const notice = createChatErrorNotice({ threadId: "thread-1", detail });

    const message = String(notice.report?.message);
    expect(message).not.toMatch(/alice|abcdefghijklmnop|bob@example\.com/);
    expect(message).toContain("[USER]");
    expect(notice.streamId).toBe(NO_STREAM_ID);
    expect(notice.report?.stream).toBeUndefined();
    // 错误条状态本身的 detail 不改，只有报告脱敏。
    expect(notice.detail.message).toContain("alice");
  });

  it("keeps code / known when the text key is overridden", () => {
    const detail = createDabErrorDetail(LOCAL_ERROR_CODE.THREAD_FORK_FAILED, "x", {
      retryable: true,
    });
    const notice = createChatErrorNotice({ threadId: "t", detail, textKey: "custom.key" });
    expect(notice.decision.textKey).toBe("custom.key");
    expect(notice.decision.known).toBe(true);
    expect(notice.report?.known).toBe(true);
  });

  it("writes into the notice map without touching other threads", () => {
    const detail = createDabErrorDetail("A", "a", { retryable: false });
    const other = createChatErrorNotice({ threadId: "other", detail });
    const next = withErrorNotice({ other }, { threadId: "thread-1", detail });
    expect(next.other).toBe(other);
    expect(next["thread-1"]?.report?.thread).toBe("thread-1");
  });
});

describe("resolveNoticeReport", () => {
  it("completes app / platform and formats exactly what copy-detail shows", async () => {
    const detail = createDabErrorDetail("SOMETHING_NEW", "boom", { retryable: false });
    const notice = createChatErrorNotice({
      threadId: "thread-1",
      detail,
      streamId: "s1",
      createdAt: CREATED_AT,
    });

    const report = await resolveNoticeReport(notice, "thread-1");
    expect(Object.keys(report).slice(0, 4)).toEqual(["time", "app", "platform", "thread"]);
    expect(report.app).toBe("1.2.3");
    expect(report.platform).toBe("windows");
    expect(await resolveNoticeReportText(notice, "thread-1")).toBe(formatErrorReportText(report));
  });

  it("builds a report on the fly for legacy notices without one", async () => {
    getAppVersionInfo.mockRejectedValue(new Error("offline"));
    const detail = createDabErrorDetail("X", "legacy", { retryable: false });
    const legacy = {
      detail,
      decision: decideDabError(detail),
      streamId: "",
      createdAt: CREATED_AT,
    };
    const text = await resolveNoticeReportText(legacy, "thread-1");
    expect(text.split("\n")).toEqual([
      "time: 2026-10-23T08:00:00.000Z",
      "thread: thread-1",
      "model: m-pinned",
      "code: X",
      "known: false",
      "message: legacy",
      "retryable: false",
    ]);
  });
});
