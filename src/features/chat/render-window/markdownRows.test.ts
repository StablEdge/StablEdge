import { describe, expect, it } from "vitest";
import { CHAT_MARKDOWN_ROW_CHAR_LIMIT } from "./constants";
import { splitMarkdownRenderRows } from "./markdownRows";

describe("splitMarkdownRenderRows", () => {
  it("keeps short markdown in one row", () => {
    expect(splitMarkdownRenderRows("# title\n\nbody")).toEqual(["# title\n\nbody"]);
  });

  it("never cuts a fenced code block", () => {
    const fenced = `\`\`\`ts\n${"const value = 1;\n".repeat(CHAT_MARKDOWN_ROW_CHAR_LIMIT)}\`\`\`\n`;
    const rows = splitMarkdownRenderRows(`intro\n\n${fenced}\n\nafter`);
    expect(rows.join("")).toBe(`intro\n\n${fenced}\n\nafter`);
    expect(rows.some((row) => row.includes("```ts") && row.includes("```\n"))).toBe(true);
  });
});
