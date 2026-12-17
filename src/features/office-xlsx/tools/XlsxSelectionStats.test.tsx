// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { XlsxQuery, XlsxQueryResult, XlsxRange, XlsxSpan } from "../../../generated/commands";
import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import type { XlsxSelection } from "../interaction/selectionTypes";
import { XLSX_STATS_DEBOUNCE_MS, XLSX_STATS_MAX_BLOCKS } from "./selectionStats";
import { useXlsxSelectionStats } from "./XlsxSelectionStats";

const LAST_ROW = 1048575;

function selection(ranges: XlsxRange[]): XlsxSelection {
  const pos = { row: ranges[0]!.r0, col: ranges[0]!.c0 };
  return { ranges, activeRange: 0, active: pos, anchor: pos, mode: "cells", object: null };
}

function fakeSession() {
  const query = vi.fn(
    async (_query: XlsxQuery): Promise<XlsxQueryResult> => ({
      kind: "stats",
      count: 2,
      numericCount: 2,
      sum: 3,
      average: 1.5,
      min: 1,
      max: 2,
    }),
  );
  return { session: { rev: 0, query } as unknown as XlsxSessionHandle, query };
}

async function runStats(ranges: XlsxRange[], visibleRows: XlsxSpan[] | null) {
  const { session, query } = fakeSession();
  renderHook(() => useXlsxSelectionStats(session, "s1", selection(ranges), visibleRows));
  await act(async () => {
    vi.advanceTimersByTime(XLSX_STATS_DEBOUNCE_MS);
  });
  return query;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("useXlsxSelectionStats request", () => {
  it("sends the selection as is without a filter (no extra fields)", async () => {
    const ranges = [{ r0: 0, c0: 0, r1: 3, c1: 1 }];
    const query = await runStats(ranges, null);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]![0]).toStrictEqual({ kind: "stats", sheetId: "s1", ranges });
  });

  it("sends only the visible rows (0-based, inclusive) under a filter", async () => {
    const query = await runStats(
      [{ r0: 0, c0: 0, r1: 3, c1: 1 }],
      [
        { start: 0, end: 0 },
        { start: 2, end: LAST_ROW },
      ],
    );
    expect(query.mock.calls[0]![0]).toStrictEqual({
      kind: "stats",
      sheetId: "s1",
      ranges: [
        { r0: 0, c0: 0, r1: 0, c1: 1 },
        { r0: 2, c0: 0, r1: 3, c1: 1 },
      ],
    });
  });

  it("sends nothing past the block limit or when everything is filtered out", async () => {
    const n = XLSX_STATS_MAX_BLOCKS + 1;
    const everyOther = Array.from({ length: n }, (_, i) => ({ start: 2 * i, end: 2 * i }));
    expect(await runStats([{ r0: 0, c0: 0, r1: 2 * n, c1: 0 }], everyOther)).not.toHaveBeenCalled();
    const gone = [{ start: 5, end: LAST_ROW }];
    expect(await runStats([{ r0: 0, c0: 0, r1: 4, c1: 0 }], gone)).not.toHaveBeenCalled();
  });
});
