import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommand = vi.hoisted(() => vi.fn());
vi.mock("./invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./invoke")>()),
  invokeCommand,
}));

import { CMD } from "./commands";
import { getIntakeLastReport, isIntakeTickSummary } from "./issueIntakeReportCommands";

const SUMMARY = {
  at: 1,
  queued: 2,
  duplicates: 0,
  judged: 3,
  judgeFailed: 1,
  judgeDeferred: 1,
  autoAccepted: 0,
  replied: 0,
  errorCount: 1,
  errors: ["boom"],
};

describe("issueIntakeReportCommands", () => {
  beforeEach(() => invokeCommand.mockReset());

  it("narrows a well-formed summary", async () => {
    invokeCommand.mockResolvedValue(SUMMARY);
    await expect(getIntakeLastReport()).resolves.toEqual(SUMMARY);
    expect(invokeCommand).toHaveBeenCalledWith(CMD.ISSUE_INTAKE_LAST_REPORT);
  });

  it("returns null before the first tick or for a malformed payload", async () => {
    invokeCommand.mockResolvedValue(null);
    await expect(getIntakeLastReport()).resolves.toBeNull();
    invokeCommand.mockResolvedValue({ ...SUMMARY, judged: "3" });
    await expect(getIntakeLastReport()).resolves.toBeNull();
    expect(isIntakeTickSummary({ ...SUMMARY, errors: [1] })).toBe(false);
  });
});
