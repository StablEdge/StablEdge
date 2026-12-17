import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";

const invokeCmd = vi.hoisted(() => vi.fn(async () => null));
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd,
}));

import type { IssueDetail, IssueDispatchRecord } from "../../../generated/commands";
import { initI18n } from "../../../i18n";
import { DISPATCH_RECORD_TEST_ID } from "../colleague/dispatchRecordConstants";
import { useDispatchRecordsStore } from "../colleague/dispatchRecordsStore";
import { issueRecord } from "../issueTestFixtures";
import { DetailDispatchRecords } from "./DetailDispatchRecords";
import { useTimelineAnchorStore } from "./timelineAnchorStore";

function rec(anchor: string, overrides: Partial<IssueDispatchRecord>): IssueDispatchRecord {
  return {
    issueId: "iss-1",
    assigneeUserUuid: "u",
    assigneeDisplay: "周八",
    dispatchedAt: 1,
    outcome: "recalled",
    endedAt: 2,
    reason: null,
    reasonCode: null,
    anchorHistoryId: anchor,
    ...overrides,
  };
}

const DISPATCHED = { id: "h1", at: 1, actor: "self", kind: "dispatched", text: "colleague:u" };

function detailOf(history: IssueDetail["history"]): IssueDetail {
  return { issue: issueRecord({ assigneeKind: "self" }), links: [], history, mandate: null };
}

describe("DetailDispatchRecords（待办历史 F3b）", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });
  beforeEach(() => {
    invokeCmd.mockClear();
    useTimelineAnchorStore.setState({ anchor: null });
    useDispatchRecordsStore.setState({
      records: [
        rec("h3", { outcome: "declined", assigneeDisplay: null, reason: "不熟悉预算口径" }),
        rec("h2", { outcome: "recalled" }),
        rec("hx", { issueId: "other" }),
      ],
    });
  });

  it("每一次派出一张卡：对方（取不到写「同事」）、结局、原因；点卡定位时间线", () => {
    render(<DetailDispatchRecords detail={detailOf([DISPATCHED])} />);
    const section = screen.getByTestId(DISPATCH_RECORD_TEST_ID.side);
    const cards = within(section).getAllByTestId(DISPATCH_RECORD_TEST_ID.card);
    expect(cards).toHaveLength(2);
    expect(cards[0].textContent).toMatch(/^同事被拒绝/);
    expect(cards[0].textContent).toMatch(/不熟悉预算口径$/);
    expect(cards[1].textContent).toMatch(/^周八已收回/);
    fireEvent.click(cards[1]);
    expect(useTimelineAnchorStore.getState().anchor).toMatchObject({
      issueId: "iss-1",
      historyId: "h2",
    });
    expect(invokeCmd).toHaveBeenCalled();
  });

  it("历史里没有派出过的任务不画、也不去读", () => {
    render(<DetailDispatchRecords detail={detailOf([])} />);
    expect(screen.queryByTestId(DISPATCH_RECORD_TEST_ID.side)).toBeNull();
    expect(invokeCmd).not.toHaveBeenCalled();
  });
});
