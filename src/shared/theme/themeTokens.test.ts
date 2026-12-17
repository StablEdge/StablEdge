import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { THEME_TOKEN, cssColorToHex, readThemeHexColor } from "./themeTokens";

const INDEX_CSS = readFileSync(fileURLToPath(new URL("../../index.css", import.meta.url)), "utf8");

/** 取出选择器以 `header` 结尾的第一个规则块正文。token 块内没有嵌套花括号。 */
function blockBody(css: string, header: RegExp): string {
  const match = header.exec(css);
  if (!match) throw new Error(`block not found: ${header}`);
  const start = match.index + match[0].length;
  const end = css.indexOf("}", start);
  return css.slice(start, end);
}

function definesVar(body: string, name: string): boolean {
  const escaped = name.replace(/[-]/g, "\\-");
  return new RegExp(`(^|[\\s;])${escaped}\\s*:`, "m").test(body);
}

const ROOT_BODY = blockBody(INDEX_CSS, /^:root\s*\{/m);
const DARK_BODY = blockBody(INDEX_CSS, /^\.dark\s*\{/m);

describe("THEME_TOKEN", () => {
  it("keeps PRIMARY pointing at --wna-primary", () => {
    expect(THEME_TOKEN.PRIMARY).toBe("--wna-primary");
  });

  it("only holds CSS variable names, never color literals", () => {
    for (const name of Object.values(THEME_TOKEN)) {
      expect(name).toMatch(/^--[a-z0-9-]+$/);
    }
  });

  it.each(Object.entries(THEME_TOKEN))("%s is defined in :root and .dark", (_key, name) => {
    expect(definesVar(ROOT_BODY, name)).toBe(true);
    expect(definesVar(DARK_BODY, name)).toBe(true);
  });

  it("reports a variable missing from a block", () => {
    expect(definesVar(DARK_BODY, "--not-a-theme-token")).toBe(false);
  });
});

describe("cssColorToHex", () => {
  it.each([
    ["#ABC", "#aabbcc"],
    ["#abcd", "#aabbccdd"],
    ["#18181B", "#18181b"],
    ["#00000026", "#00000026"],
    ["rgb(24, 24, 27)", "#18181b"],
    ["rgba(0, 0, 0, 0.15)", "#00000026"],
    ["rgba(255, 255, 255, 1)", "#ffffff"],
    ["rgb(255 0 0 / 50%)", "#ff000080"],
    ["rgb(100%, 0%, 0%)", "#ff0000"],
    ["  rgb(300, -4, 0)  ", "#ff0000"],
  ])("%s -> %s", (input, expected) => {
    expect(cssColorToHex(input)).toBe(expected);
  });

  it.each(["", "red", "hsl(0 0% 0%)", "#12", "rgb(1, 2)", "rgb(a, b, c)", "rgb(1 2 3 4 / 1)"])(
    "rejects %j",
    (input) => {
      expect(cssColorToHex(input)).toBeNull();
    },
  );

  it("readThemeHexColor returns null without a document", () => {
    expect(readThemeHexColor(THEME_TOKEN.TERMINAL_FG)).toBeNull();
  });
});
