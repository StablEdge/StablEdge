import { beforeEach, describe, expect, it } from "vitest";
import { EMPTY_FILE_SEARCH_SLICE, parseGlobList, useFileSearchStore } from "./fileSearchStore";

describe("fileSearchStore view", () => {
  beforeEach(() => useFileSearchStore.setState({ open: false, byWorkspace: {} }));

  it("keeps a stable empty slice reference so selectors do not loop", () => {
    const { getSlice } = useFileSearchStore.getState();
    expect(getSlice("missing")).toBe(EMPTY_FILE_SEARCH_SLICE);
    expect(getSlice("missing")).toBe(getSlice(null));
  });

  it("bumps focusNonce without clearing the query when reopened", () => {
    const { openView, patch } = useFileSearchStore.getState();
    openView("ws-1");
    patch("ws-1", { query: "needle" });
    openView("ws-1");
    const slice = useFileSearchStore.getState().getSlice("ws-1");
    expect(useFileSearchStore.getState().open).toBe(true);
    expect(slice.query).toBe("needle");
    expect(slice.focusNonce).toBe(2);
  });

  it("keeps per-workspace queries independent", () => {
    const { patch, getSlice } = useFileSearchStore.getState();
    patch("ws-1", { query: "a" });
    patch("ws-2", { query: "b" });
    expect(getSlice("ws-1").query).toBe("a");
    expect(getSlice("ws-2").query).toBe("b");
  });
});

describe("parseGlobList", () => {
  it("splits commas semicolons and newlines", () => {
    expect(parseGlobList("*.ts, *.tsx; src/**\n!dist")).toEqual([
      "*.ts",
      "*.tsx",
      "src/**",
      "!dist",
    ]);
  });

  it("drops empty tokens", () => {
    expect(parseGlobList("  , , ")).toEqual([]);
  });
});
