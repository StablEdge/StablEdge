import { describe, expect, it } from "vitest";
import { SEARCH_CATEGORIES, SEARCH_CATEGORY, visibleSearchCategories } from "./constants";

describe("visibleSearchCategories", () => {
  it("开放插件的系统上分栏一个不少", () => {
    expect(visibleSearchCategories(true)).toEqual(SEARCH_CATEGORIES);
  });

  it("不开放插件的系统上只少「插件」栏，顺序不变", () => {
    expect(visibleSearchCategories(false)).toEqual([
      SEARCH_CATEGORY.ALL,
      SEARCH_CATEGORY.CONVERSATIONS,
      SEARCH_CATEGORY.SETTINGS,
      SEARCH_CATEGORY.SKILLS,
    ]);
  });
});
