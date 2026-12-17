// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LOW_GRAPHICS_ATTR } from "./constants";
import { applyLowGraphics } from "./lowGraphics";

describe("applyLowGraphics", () => {
  it("开启挂属性、关闭撤属性，重复调用不出错", () => {
    const root = document.createElement("html");
    applyLowGraphics(true, root);
    applyLowGraphics(true, root);
    expect(root.hasAttribute(LOW_GRAPHICS_ATTR)).toBe(true);
    applyLowGraphics(false, root);
    expect(root.hasAttribute(LOW_GRAPHICS_ATTR)).toBe(false);
  });

  // 组件不读开关，效果全靠这份样式；选择器写错只会静默失效，这里守住几条关键规则。
  it("样式表用同一个属性名，并覆盖模糊、光球与流式淡入", () => {
    const css = readFileSync(join(__dirname, "lowGraphics.css"), "utf8");
    const selector = `html[${LOW_GRAPHICS_ATTR}]`;
    expect(css).toContain(`${selector} *::before`);
    expect(css).toMatch(/backdrop-filter: none !important/);
    expect(css).toContain(`${selector} .sd-siri-orb__visual *`);
    expect(css).toContain('span[style*="x-markdown-fade-in"]');
    expect(css).toContain(".ant-think-motion-blink");
    expect(css).not.toMatch(/:is\([^)]*::/);
  });
});
