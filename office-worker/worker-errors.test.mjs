import { describe, expect, it } from "vitest";
import { OFFICE_WORKER_ERROR, OfficeWorkerError, failurePayload } from "./worker-errors.mjs";

describe("failurePayload", () => {
  it("carries the registered code for OfficeWorkerError", () => {
    const error = new OfficeWorkerError(OFFICE_WORKER_ERROR.SHEET_NOT_FOUND, "sheet 9 missing");
    expect(failurePayload(3, error)).toEqual({
      id: 3,
      ok: false,
      error: "sheet 9 missing",
      code: "OFFICE_SHEET_NOT_FOUND",
    });
  });

  it("keeps the legacy shape for plain errors", () => {
    expect(failurePayload(4, new Error("boom"))).toEqual({ id: 4, ok: false, error: "boom" });
    expect(failurePayload(null, "raw")).toEqual({ id: null, ok: false, error: "raw" });
  });

  it("never forwards a code property from foreign errors", () => {
    const foreign = Object.assign(new Error("x"), { code: "ENOENT" });
    expect(failurePayload(5, foreign)).not.toHaveProperty("code");
  });
});
