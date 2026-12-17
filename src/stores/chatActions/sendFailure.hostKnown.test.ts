import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../chatPersistence", () => ({ saveThreadNow: vi.fn(), scheduleSave: vi.fn() }));

import { formatErrorReport } from "../../features/chat/errors/errorReport";
import type { ChatSegment } from "../../entities/chat/types";
import { createDabErrorDetail } from "../../entities/errors";
import { i18n, initI18n } from "../../i18n";
import { ERROR_CODE } from "../../platform/errorCodes";
import { QUOTA_ERROR } from "../../platform/quotaErrorCodes";
import type { ChatState } from "../chatState";
import type { ChatSet } from "./actionTypes";
import { createSendConfirmation } from "./sendConfirmation";
import { QUOTA_LEDGER_BUSY_TEXT_KEY, THREAD_STREAM_ACTIVE_TEXT_KEY } from "./sendConstants";
import { failLocalTurn, handleThreadStreamActive, sendErrorNotice } from "./sendFailure";

const THREAD = "t1";
const STREAM = "s1";
const STREAM_ACTIVE_MESSAGE = "thread t1 already has active stream old";
// 不在 DAB、本地、宿主任何目录里的码（AGENT_OP_FAILED 已进本地目录，判为已知）。
const UNREGISTERED_CODE = "TEST_UNREGISTERED_CODE";
const USER_SEGMENT_ID = "u";

const streamActiveDetail = () =>
  createDabErrorDetail(ERROR_CODE.AGENT_THREAD_STREAM_ACTIVE, STREAM_ACTIVE_MESSAGE, {
    retryable: false,
  });

function localTurn() {
  const user: ChatSegment = {
    id: USER_SEGMENT_ID,
    threadId: THREAD,
    turnId: "turn-user",
    seqNo: 1,
    createdAt: 1,
    role: "user",
    segType: "user",
    content: "你好",
  };
  const state = {
    activeThreadId: THREAD,
    segmentsByThread: { [THREAD]: [user] },
    streamingByThread: { [THREAD]: { turnId: "turn-assistant", streamId: STREAM } },
    errorNoticeByThread: {},
  } as unknown as ChatState;
  const set: ChatSet = (update) => {
    Object.assign(state, typeof update === "function" ? update(state) : update);
  };
  const turn = {
    set,
    get: () => state,
    tid: THREAD,
    streamId: STREAM,
    userTurnId: "turn-user",
    assistantTurnId: "turn-assistant",
  };
  return { state, turn };
}

describe("send failure marks host known codes", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("flags the stream-active notice as known and keeps the wrap-up text", () => {
    const notice = sendErrorNotice(
      THREAD,
      streamActiveDetail(),
      STREAM,
      THREAD_STREAM_ACTIVE_TEXT_KEY,
    );
    expect(notice.decision.known).toBe(true);
    expect(notice.decision.textKey).toBe(THREAD_STREAM_ACTIVE_TEXT_KEY);
  });

  it("leaves codes outside the host catalog unknown", () => {
    const detail = createDabErrorDetail(UNREGISTERED_CODE, "down", { retryable: false });
    expect(sendErrorNotice(THREAD, detail, STREAM).decision.known).toBe(false);
  });

  it("direct send banner is known, uses threadStreamActive and reports known: true", () => {
    const { state, turn } = localTurn();
    const confirmation = createSendConfirmation({}, USER_SEGMENT_ID);
    handleThreadStreamActive(turn, streamActiveDetail(), confirmation);

    const notice = state.errorNoticeByThread[THREAD];
    expect(notice).toBeDefined();
    expect(notice.decision.known).toBe(true);
    expect(notice.decision.textKey).toBe(THREAD_STREAM_ACTIVE_TEXT_KEY);
    expect(i18n.t(`chat:${notice.decision.textKey}`)).toBe("上一轮还在收尾，请稍后重发。");
    const report = formatErrorReport(notice, { threadId: THREAD });
    expect(report).toContain(`code: ${ERROR_CODE.AGENT_THREAD_STREAM_ACTIVE}`);
    expect(report).toContain("known: true");
    expect(notice.report?.known).toBe(true);
  });

  it("quota ledger busy after the automatic resend is known and uses its own text", () => {
    const { state, turn } = localTurn();
    const confirmation = createSendConfirmation({}, USER_SEGMENT_ID);
    const detail = createDabErrorDetail(QUOTA_ERROR.QUOTA_LEDGER_BUSY, "database is locked", {
      retryable: true,
    });
    failLocalTurn(turn, detail, confirmation);

    const notice = state.errorNoticeByThread[THREAD];
    expect(notice.decision.known).toBe(true);
    expect(notice.decision.textKey).toBe(QUOTA_LEDGER_BUSY_TEXT_KEY);
    expect(i18n.t(`chat:${notice.decision.textKey}`)).toBe(
      "本地数据库正忙，已自动重试仍未发出，请稍后重发。",
    );
    // 用户直接发送：用户段保留，原文不丢。
    expect(state.segmentsByThread[THREAD].map((segment) => segment.id)).toEqual([USER_SEGMENT_ID]);
  });
});
