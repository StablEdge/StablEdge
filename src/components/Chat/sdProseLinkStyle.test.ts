import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const INDEX_CSS = readFileSync(fileURLToPath(new URL("../../index.css", import.meta.url)), "utf8");

/** 取出选择器文本完全等于 `selector` 的规则块正文（块内无嵌套花括号）。 */
function ruleBody(selector: string): string {
  const header = `\n${selector} {`;
  const start = INDEX_CSS.indexOf(header);
  if (start < 0) throw new Error(`rule not found: ${selector}`);
  const bodyStart = start + header.length;
  return INDEX_CSS.slice(bodyStart, INDEX_CSS.indexOf("}", bodyStart));
}

const BODY_LINK = '.sd-prose.sd-prose a:not([data-testid="chat-path-link"])';

describe("sd-prose 正文链接样式", () => {
  it("正文链接常驻淡下划线，颜色读 --fg-link", () => {
    const body = ruleBody(BODY_LINK);
    expect(body).toMatch(/color:\s*var\(--fg-link\);/);
    expect(body).toMatch(/text-decoration:\s*underline;/);
    expect(body).toMatch(/text-decoration-thickness:\s*1px;/);
    expect(body).toMatch(/text-underline-offset:\s*3px;/);
    expect(body).toMatch(
      /text-decoration-color:\s*color-mix\(in srgb, var\(--fg-link\) 40%, transparent\);/,
    );
  });

  it("悬停时下划线换成实色", () => {
    expect(ruleBody(`${BODY_LINK}:hover`)).toMatch(/text-decoration-color:\s*var\(--fg-link\);/);
  });

  it("文件路径链接不带下划线：没有不带排除条件的 sd-prose 链接规则", () => {
    expect(INDEX_CSS).not.toMatch(/\.sd-prose\.sd-prose a(:hover)?\s*\{/);
  });

  it("--fg-link 在浅色和深色里都有定义", () => {
    const root = INDEX_CSS.slice(INDEX_CSS.indexOf(":root {"));
    const dark = INDEX_CSS.slice(INDEX_CSS.indexOf("\n.dark {"));
    expect(root.slice(0, root.indexOf("}"))).toMatch(/--fg-link:\s*var\(--brand-600\);/);
    expect(dark.slice(0, dark.indexOf("}"))).toMatch(/--fg-link:\s*#69a6ff;/);
  });
});
