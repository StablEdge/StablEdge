/**
 * `useLocalTaskMapping`：宿主 `lookup` 回 `mapping.state = deleted`（Q261 墓碑）时解析成 `deleted`，
 * 带上 issueId 与 restorable；旧宿主不带 `mapping` 时仍按 issue 有无判断。
 */
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.fn();
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));

const { installAccountScopeToken, resetAccountScopeForTest } =
  await import("../../../platform/accountScope");
const { issueRecord } = await import("../issueTestFixtures");
const { deletedOf, useLocalTaskMapping } = await import("./useLocalTaskMapping");
const { LOCAL_MAPPING } = await import("./taskActionConstants");

const SHARE = "share-1";

beforeEach(() => {
  invokeCmd.mockReset();
  resetAccountScopeForTest();
  installAccountScopeToken("scope-1" as never);
});

describe("useLocalTaskMapping 解析本机已删除", () => {
  it("宿主回 deleted 时解析成 deleted，带 issueId 与 restorable", async () => {
    invokeCmd.mockResolvedValue({
      issue: issueRecord({ id: "iss-dead" }),
      task: null,
      mapping: { state: "deleted", issue_id: "iss-dead", restorable: true },
    });
    const { result } = renderHook(() => useLocalTaskMapping(SHARE, "accepted", true));
    await waitFor(() =>
      expect(result.current.mapping).toEqual({
        kind: LOCAL_MAPPING.deleted,
        issueId: "iss-dead",
        restorable: true,
      }),
    );
  });

  it("mapping 缺失或不是 deleted 时不当作已删除", () => {
    expect(deletedOf(undefined)).toBeNull();
    expect(deletedOf({ state: "mapped", issue_id: "iss-1" })).toBeNull();
    expect(deletedOf({ state: "deleted" })).toBeNull();
    expect(deletedOf({ state: "deleted", issue_id: "iss-1" })).toEqual({
      kind: LOCAL_MAPPING.deleted,
      issueId: "iss-1",
      restorable: false,
    });
  });
});
