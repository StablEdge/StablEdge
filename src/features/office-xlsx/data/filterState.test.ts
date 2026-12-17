import { describe, expect, it } from "vitest";

import { NO_FILTERS, hasFilters, toQueryFilters, withColumnFilter } from "./filterState";

describe("filterState", () => {
  it("设列和取消列都不改原对象", () => {
    const one = withColumnFilter(NO_FILTERS, 2, new Set(["a"]));
    expect(hasFilters(NO_FILTERS)).toBe(false);
    expect(hasFilters(one)).toBe(true);
    const none = withColumnFilter(one, 2, null);
    expect(hasFilters(none)).toBe(false);
    expect(one.get(2)).toEqual(new Set(["a"]));
  });

  it("空串拆成 blanks，按列号排序", () => {
    const filters = withColumnFilter(
      withColumnFilter(NO_FILTERS, 3, new Set(["x", ""])),
      1,
      new Set(),
    );
    expect(toQueryFilters(filters)).toEqual([
      { col: 1, values: [], blanks: false },
      { col: 3, values: ["x"], blanks: true },
    ]);
  });
});
