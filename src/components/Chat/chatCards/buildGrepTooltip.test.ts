import { describe, expect, it, vi } from "vitest";

vi.mock("../../../i18n/t", () => ({
  tChat: (key: string) => (key === "tool.search.filesOnly" ? "仅文件名" : key),
  tNs: (_ns: string, key: string) => key,
}));

import { buildGrepTooltip } from "./ToolCallCards";

const ROOT = "C:\\Users\\me\\repo";
const tooltip = (input: object, root: string | null = ROOT) =>
  buildGrepTooltip(JSON.stringify(input), root);

describe("buildGrepTooltip", () => {
  it("reads text_file search's query (not only legacy pattern)", () => {
    expect(tooltip({ action: "search", query: "needle", path: `${ROOT}\\src` })).toBe(
      "needle · src",
    );
  });

  it("falls back to legacy grep pattern", () => {
    expect(tooltip({ pattern: "legacy", path: "src/a.ts" })).toBe("legacy · src/a.ts");
  });

  it("appends glob and files-only after the scope", () => {
    expect(tooltip({ query: "q", path: "src", glob: "*.rs", mode: "files" })).toBe(
      "q · src · *.rs · 仅文件名",
    );
  });

  it("without path shows only the query; outside the workspace only the last two segments", () => {
    expect(tooltip({ query: "q" })).toBe("q");
    expect(tooltip({ query: "q", path: "D:\\x\\src\\tools\\definitions.ts" })).toBe(
      "q · tools/definitions.ts",
    );
  });
});
