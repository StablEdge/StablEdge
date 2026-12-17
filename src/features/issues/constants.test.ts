import { describe, expect, it } from "vitest";
import {
  ISSUE_CLAIM_LEASE_MS,
  ISSUE_SAVE_TIMEOUT_MS,
  ISSUE_STREAM_ACTIVE_MAX_ATTEMPTS,
  ISSUE_STREAM_ACTIVE_RETRY_MS,
} from "./constants";

/** 预算须小于租约的这个比例：留出余量给最后一次发送与结算。 */
const LEASE_BUDGET_FRACTION = 2;

describe("issue delivery timing budget", () => {
  const holdBudget = ISSUE_STREAM_ACTIVE_MAX_ATTEMPTS * ISSUE_STREAM_ACTIVE_RETRY_MS;

  it("keeps the claim-holding resend budget well under half the claim lease", () => {
    expect(holdBudget).toBeLessThan(ISSUE_CLAIM_LEASE_MS / LEASE_BUDGET_FRACTION);
  });

  it("times out an unsaved send before the claim lease expires", () => {
    expect(ISSUE_SAVE_TIMEOUT_MS).toBeLessThan(ISSUE_CLAIM_LEASE_MS);
  });

  it("settles before the lease even when the last resend waits out the save timeout", () => {
    expect(holdBudget + ISSUE_SAVE_TIMEOUT_MS).toBeLessThan(ISSUE_CLAIM_LEASE_MS);
  });
});
