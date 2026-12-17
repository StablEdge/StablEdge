/**
 * 空闲暂停的样式契约：属性名 / 值与 constants.ts 一致；只选三处装饰动画；
 * 存储升级页的光球（div.sd-siri-orb）与岛的环、状态类动画不被选中；规则不进 index.css。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { IDLE_MOTION_ATTR, IDLE_MOTION_PAUSED } from "./constants";

const css = readFileSync(join(__dirname, "idleMotionPause.css"), "utf8");
const indexCss = readFileSync(join(__dirname, "../../index.css"), "utf8");
const indexTs = readFileSync(join(__dirname, "index.ts"), "utf8");
const mainTsx = readFileSync(join(__dirname, "../../main.tsx"), "utf8");

const SWITCH = `html[${IDLE_MOTION_ATTR}="${IDLE_MOTION_PAUSED}"]`;
const ORB_SCOPE = `${SWITCH} button.sd-siri-orb:not(:hover)`;
/** 六层里带动画的四层（外圈光晕 __halo 已于 12-09 去掉）。 */
const ORB_PARTS = ["mesh", "rim-a", "rim-b", "glint"];

/** 去掉注释后的规则文本，免得注释里提到的类名被当成选择器。 */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "");
}

interface Rule {
  selectors: string[];
  body: string;
}

function parseRules(text: string): Rule[] {
  const rules: Rule[] = [];
  for (const match of stripComments(text).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = match[1]
      .split(",")
      .map((selector) => selector.trim())
      .filter(Boolean);
    rules.push({ selectors, body: match[2].trim() });
  }
  return rules;
}

describe("idleMotionPause.css", () => {
  const rules = parseRules(css);
  const selectors = rules.flatMap((rule) => rule.selectors);

  it("光球、红点、箭头各一条规则，只改 play-state 且带 !important", () => {
    expect(rules).toHaveLength(3);
    for (const rule of rules) {
      expect(rule.body).toBe("animation-play-state: paused !important;");
    }
  });

  it("每个选择器都以暂停开关开头", () => {
    for (const selector of selectors) expect(selector.startsWith(`${SWITCH} `)).toBe(true);
  });

  it("光球只选按钮形态内部的四层动画，悬停时不暂停", () => {
    const expected = ORB_PARTS.map((part) => `${ORB_SCOPE} .sd-siri-orb__${part}`);
    expect(rules[0].selectors).toEqual(expected);
  });

  it("选中的每一层在 index.css 里都还在，不选已去掉的光晕", () => {
    for (const part of ORB_PARTS) expect(indexCss).toContain(`.sd-siri-orb__${part} {`);
    expect(selectors.join("\n")).not.toContain("sd-siri-orb__halo");
  });

  it("红点与箭头各自只选一处", () => {
    expect(rules[1].selectors).toEqual([`${SWITCH} .sd-artifact-entry-dot::after`]);
    expect(rules[2].selectors).toEqual([`${SWITCH} .sd-example-pill > svg`]);
  });

  it("不选存储升级页、岛的环与状态类动画", () => {
    const text = selectors.join("\n");
    for (const name of [
      "sd-upgrade-isle",
      "sd-island-orb__ring",
      "sd-island-orb__dot",
      "animate-spin",
      "shimmer",
      "data-status",
    ]) {
      expect(text).not.toContain(name);
    }
    // 光球必须用 button 限定：存储升级页的外层是 div.sd-siri-orb。
    expect(text).not.toMatch(/(^|\s)\.sd-siri-orb(\s|:|$)/m);
  });
});

describe("接线", () => {
  it("暂停规则不写进 index.css", () => {
    expect(indexCss).not.toContain(IDLE_MOTION_ATTR);
  });

  it("样式由 index.ts 引入，main.tsx 装载一次", () => {
    expect(indexTs).toContain('import "./idleMotionPause.css";');
    expect(mainTsx).toContain(
      'import { installIdleMotionPause } from "./features/idle-motion-pause";',
    );
    // 装在「不是截图框选窗」那一块里（要订阅原生焦点），所以允许缩进。
    expect(mainTsx.match(/^\s*installIdleMotionPause\(\);$/gm)).toHaveLength(1);
  });
});
