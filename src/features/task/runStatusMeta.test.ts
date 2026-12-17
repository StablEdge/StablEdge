import { describe, expect, it } from "vitest";
import { RUN_STATUS_META } from "./constants";
import { UNKNOWN_RUN_STATUS_META, runStatusMeta } from "./runStatusMeta";

describe("runStatusMeta", () => {
  it("returns the table entry for known statuses", () => {
    expect(runStatusMeta("succeeded")).toBe(RUN_STATUS_META.succeeded);
  });

  it("falls back for unknown, prototype or non-string statuses", () => {
    expect(runStatusMeta("paused_by_new_backend")).toBe(UNKNOWN_RUN_STATUS_META);
    expect(runStatusMeta("toString")).toBe(UNKNOWN_RUN_STATUS_META);
    expect(runStatusMeta(undefined)).toBe(UNKNOWN_RUN_STATUS_META);
    expect(runStatusMeta(null)).toBe(UNKNOWN_RUN_STATUS_META);
  });
});
