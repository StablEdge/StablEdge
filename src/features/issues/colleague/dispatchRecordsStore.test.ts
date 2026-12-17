import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd,
}));

import { recordsOfIssue, useDispatchRecordsStore } from "./dispatchRecordsStore";

const RECORD = {
  issueId: "i-1",
  assigneeUserUuid: "u-1",
  assigneeDisplay: "李四",
  dispatchedAt: 1,
  outcome: "declined",
  endedAt: 2,
  reason: null,
  reasonCode: null,
  anchorHistoryId: "h-1",
};

describe("dispatchRecordsStore（待办历史 F3b）", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    useDispatchRecordsStore.setState({ records: [] });
  });

  it("一次读全部任务的派出记录，按任务取", async () => {
    invokeCmd.mockResolvedValue([RECORD, { ...RECORD, issueId: "i-2", anchorHistoryId: "h-2" }]);
    await useDispatchRecordsStore.getState().refresh();
    expect(invokeCmd).toHaveBeenCalledWith(CMD.ISSUE_DISPATCH_RECORDS, { issueId: null });
    const { records } = useDispatchRecordsStore.getState();
    expect(recordsOfIssue(records, "i-1").map((r) => r.anchorHistoryId)).toEqual(["h-1"]);
  });

  it("失败或回的不是记录时保留上次的；数组里不像记录的丢掉", async () => {
    invokeCmd.mockResolvedValueOnce([RECORD, { id: "iss-x" }]);
    await useDispatchRecordsStore.getState().refresh();
    invokeCmd.mockRejectedValueOnce(new Error("host down"));
    await useDispatchRecordsStore.getState().refresh();
    invokeCmd.mockResolvedValueOnce({ issue: {} });
    await useDispatchRecordsStore.getState().refresh();
    expect(useDispatchRecordsStore.getState().records).toEqual([RECORD]);
  });
});
