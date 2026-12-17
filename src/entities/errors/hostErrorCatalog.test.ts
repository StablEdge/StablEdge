import { describe, expect, it } from "vitest";
import { ERROR_CODE } from "../../platform/errorCodes";
import { QUOTA_ERROR } from "../../platform/quotaErrorCodes";
import { DAB_ERROR_CODE } from "./dabError";
import { HOST_KNOWN_ERROR_CODES, isHostKnownErrorCode } from "./hostErrorCatalog";

describe("host known error catalog", () => {
  it("lists the thread stream active code from the platform constants", () => {
    expect(HOST_KNOWN_ERROR_CODES.has(ERROR_CODE.AGENT_THREAD_STREAM_ACTIVE)).toBe(true);
    expect(isHostKnownErrorCode(ERROR_CODE.AGENT_THREAD_STREAM_ACTIVE)).toBe(true);
  });

  it("lists the quota ledger busy code from the quota constants", () => {
    expect(isHostKnownErrorCode(QUOTA_ERROR.QUOTA_LEDGER_BUSY)).toBe(true);
  });

  it("does not claim unrelated, DAB or empty codes", () => {
    expect(isHostKnownErrorCode(ERROR_CODE.AGENT_OP_FAILED)).toBe(false);
    expect(isHostKnownErrorCode(DAB_ERROR_CODE.MODEL_NOT_FOUND)).toBe(false);
    expect(isHostKnownErrorCode("")).toBe(false);
    expect(isHostKnownErrorCode(undefined)).toBe(false);
    expect(isHostKnownErrorCode(null)).toBe(false);
  });
});
