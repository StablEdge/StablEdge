import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDabErrorDetail } from "../../../entities/errors";
import { CMD } from "../../../platform/commands";
import type { ChatErrorNotice } from "../../../stores/chatState";
import { createChatErrorNotice } from "./errorNoticeFactory";
import { formatErrorReportText, type ErrorReport } from "./errorReport";
import { createErrorNoticeSync } from "./errorNoticeSync";
import { resolveNoticeReportText } from "./noticeReportText";

vi.mock("../../../api/appInfo", () => ({
  getAppVersionInfo: () =>
    Promise.resolve({ version: "1.2.3", build_unix: 0, platform: "windows" }),
}));
vi.mock("../../../stores/modelStore", () => ({
  useModelStore: { getState: () => ({}) },
  resolveThreadModelKey: () => "",
}));

const CREATED_AT = Date.UTC(2026, 9, 23, 8, 0, 0);

function notice(code: string, streamId = "s1"): ChatErrorNotice {
  const detail = createDabErrorDetail(code, `${code} failed`, { retryable: false });
  return createChatErrorNotice({ threadId: "t1", detail, streamId, createdAt: CREATED_AT });
}

describe("createErrorNoticeSync", () => {
  const invoke = vi.fn();
  const onError = vi.fn();

  beforeEach(() => {
    invoke.mockReset();
    invoke.mockResolvedValue(true);
    onError.mockReset();
  });

  function makeSync() {
    return createErrorNoticeSync({ invoke: invoke as never, onError });
  }

  it("reports a new notice with the exact copy-detail report", async () => {
    const sync = makeSync();
    const added = notice("BOOM");
    sync({ t1: added }, {});
    await sync.idle();

    expect(invoke).toHaveBeenCalledTimes(1);
    const [command, args] = invoke.mock.calls[0] as [string, Record<string, unknown>];
    expect(command).toBe(CMD.THREAD_ERROR_NOTICE_REPORT);
    expect(args).toMatchObject({
      threadId: "t1",
      streamId: "s1",
      code: "BOOM",
      createdAtMs: CREATED_AT,
    });
    expect(args.scopeToken).toBeTruthy();
    const report = JSON.parse(String(args.reportJson)) as ErrorReport;
    expect(report.app).toBe("1.2.3");
    expect(formatErrorReportText(report)).toContain("code: BOOM");
  });

  it("stores a report whose text equals the copy-detail text field by field", async () => {
    const sync = makeSync();
    const added = notice("NETWORK_ERROR");
    sync({ t1: added }, {});
    await sync.idle();

    const [, args] = invoke.mock.calls[0] as [string, Record<string, unknown>];
    const stored = JSON.parse(String(args.reportJson)) as ErrorReport;
    expect(formatErrorReportText(stored)).toBe(await resolveNoticeReportText(added, "t1"));
  });

  it("clears when the notice disappears and ignores unchanged notices", async () => {
    const sync = makeSync();
    const kept = notice("KEEP");
    const gone = notice("GONE");
    sync({ t1: kept }, { t1: kept, t2: gone });
    await sync.idle();

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith(CMD.THREAD_ERROR_NOTICE_CLEAR, {
      threadId: "t2",
      scopeToken: expect.anything(),
    });
  });

  it("keeps report-then-clear order for one thread", async () => {
    const sync = makeSync();
    const added = notice("BOOM");
    sync({ t1: added }, {});
    sync({}, { t1: added });
    await sync.idle();

    expect(invoke.mock.calls.map(([command]) => command)).toEqual([
      CMD.THREAD_ERROR_NOTICE_REPORT,
      CMD.THREAD_ERROR_NOTICE_CLEAR,
    ]);
  });

  it("swallows host failures and keeps syncing", async () => {
    const sync = makeSync();
    invoke.mockRejectedValueOnce(new Error("db locked"));
    const first = notice("FIRST");
    const second = notice("SECOND");
    sync({ t1: first }, {});
    sync({ t1: second }, { t1: first });
    await sync.idle();

    expect(onError).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect((invoke.mock.calls[1] as [string, { code: string }])[1].code).toBe("SECOND");
  });
});
