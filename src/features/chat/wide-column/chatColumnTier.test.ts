import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CHAT_COLUMN_WIDTHS } from "../../../shared/theme/chatLayout";
import {
  chatColumnLayoutKey,
  chatFillWidthBucket,
  effectiveChatColumnWidth,
  resolveChatColumnTier,
} from "./chatColumnTier";
import {
  CHAT_AUTO_TIERS,
  CHAT_COLUMN_AVAIL_VAR,
  CHAT_COLUMN_CAP_VAR,
  CHAT_COLUMN_CONTAINER_CLASS,
  CHAT_COLUMN_INLINE_PAD_REM,
  CHAT_COLUMN_MAX_REM,
  CHAT_COLUMN_MAX_VAR,
  CHAT_COLUMN_PAD_VAR,
  CHAT_COLUMN_TIER_HYSTERESIS_PX,
  CHAT_COLUMN_TIER_MIN_WIDTH_PX,
  CHAT_FILL_MARGIN,
  CHAT_FILL_WIDTH_BUCKET_PX,
  CHAT_FONT_FAMILY_ATTR,
  CHAT_FONT_FAMILY_VAR,
  CHAT_NAV_GUTTER_ATTR,
  CHAT_NAV_GUTTER_PX,
  CHAT_NAV_GUTTER_VAR,
  CHAT_TIER_ATTR,
  QUESTION_NAV_COLLAPSED_WIDTH_PX,
  QUESTION_NAV_INLINE_GAP_PX,
} from "./constants";
import { THREAD_VIEW_ACTIVE_ATTR, composerOverlayClassName } from "../useFloatingComposer";

const WIDE = CHAT_COLUMN_TIER_MIN_WIDTH_PX.wide;
const H = CHAT_COLUMN_TIER_HYSTERESIS_PX;

describe("resolveChatColumnTier（自动档）", () => {
  it("只在标准和宽之间切换，1080 进宽档", () => {
    expect(CHAT_AUTO_TIERS).toEqual(["wide"]);
    expect(WIDE).toBe(1080);
    expect(resolveChatColumnTier(WIDE - 1, null)).toBeNull();
    expect(resolveChatColumnTier(WIDE, null)).toBe("wide");
  });

  it("再宽也不会选到铺满", () => {
    expect(resolveChatColumnTier(WIDE * 4, null)).toBe("wide");
    expect(resolveChatColumnTier(WIDE * 4, "wide")).toBe("wide");
  });

  it("退档要比断点再窄过滞回量（24px）", () => {
    expect(H).toBe(24);
    expect(resolveChatColumnTier(WIDE - H, "wide")).toBe("wide");
    expect(resolveChatColumnTier(WIDE - H - 1, "wide")).toBeNull();
  });

  it("滞回只用于退档：标准档时进宽档仍看断点本身", () => {
    expect(resolveChatColumnTier(WIDE - H, null)).toBeNull();
    expect(resolveChatColumnTier(WIDE - 1, null)).toBeNull();
  });

  it("一次缩很多时直接退到标准", () => {
    expect(resolveChatColumnTier(WIDE / 2, "wide")).toBeNull();
  });
});

describe("effectiveChatColumnWidth", () => {
  it("标准 / 宽 / 铺满不看测得的宽度", () => {
    expect(CHAT_COLUMN_WIDTHS).toEqual(["standard", "wide", "fill"]);
    for (const width of CHAT_COLUMN_WIDTHS) {
      expect(effectiveChatColumnWidth(width, null)).toBe(width);
      expect(effectiveChatColumnWidth(width, "wide")).toBe(width);
    }
  });

  it("自动档按测得的档位，不够宽时为标准", () => {
    expect(effectiveChatColumnWidth("auto", null)).toBe("standard");
    expect(effectiveChatColumnWidth("auto", "wide")).toBe("wide");
  });

  it("有上限的两档对应 48 / 72rem，铺满不设上限", () => {
    expect(CHAT_COLUMN_MAX_REM).toEqual({ standard: 48, wide: 72 });
    expect(CHAT_COLUMN_MAX_REM).not.toHaveProperty("fill");
  });
});

describe("chatColumnLayoutKey（轮次高度缓存）", () => {
  it("包含生效档位：换档 key 就变", () => {
    const keys = CHAT_COLUMN_WIDTHS.map((w) => chatColumnLayoutKey(w, null, false, "md|default"));
    expect(new Set(keys).size).toBe(keys.length);
    for (const [index, width] of CHAT_COLUMN_WIDTHS.entries()) {
      expect(keys[index]).toContain(width);
    }
  });

  it("铺满档含宽度分桶（8px）：桶内不变，跨桶就变", () => {
    expect(CHAT_FILL_WIDTH_BUCKET_PX).toBe(8);
    expect(chatFillWidthBucket(1600)).toBe(chatFillWidthBucket(1607));
    expect(chatFillWidthBucket(1600)).not.toBe(chatFillWidthBucket(1608));
    const at = (w: number) => chatColumnLayoutKey("fill", chatFillWidthBucket(w), false, "md");
    expect(at(1600)).toBe(at(1607));
    expect(at(1600)).not.toBe(at(1608));
  });

  it("有上限的档不带宽度，问题导航让位与字号字体都进 key", () => {
    expect(chatColumnLayoutKey("wide", 200, false, "md")).toBe(
      chatColumnLayoutKey("wide", null, false, "md"),
    );
    expect(chatColumnLayoutKey("wide", null, true, "md")).not.toBe(
      chatColumnLayoutKey("wide", null, false, "md"),
    );
    expect(chatColumnLayoutKey("wide", null, false, "lg")).not.toBe(
      chatColumnLayoutKey("wide", null, false, "md"),
    );
  });
});

describe("index.css 的对话区变量", () => {
  const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8");
  const root = css.slice(css.indexOf(":root {"), css.indexOf("\n}", css.indexOf(":root {")));
  const block = (selector: string) => {
    const start = css.indexOf(`${selector} {`);
    expect(start, selector).toBeGreaterThan(-1);
    return css.slice(start, css.indexOf("\n}", start));
  };
  const container = `.${CHAT_COLUMN_CONTAINER_CLASS}`;
  const scoped = (attr: string) => `[${attr}] > ${container}`;
  const tierBlock = (tier: string) => block(`[${CHAT_TIER_ATTR}="${tier}"] > ${container}`);
  /** 每条规则的选择器与声明（去掉注释，不处理嵌套的 @media 块外层，内层仍能匹配到）。 */
  const rules = () =>
    [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
      // `@tailwind base;` 这类无块语句会粘在后面第一条规则的选择器前，按分号切掉。
      selector: (m[1].split(";").pop() ?? "").trim(),
      body: m[2],
    }));
  const compact = (text: string) => text.replace(/\s+/g, " ");

  it("对话视图外的兜底列宽写在 :root，与原 max-w-3xl 相同", () => {
    expect(root).toContain(`${CHAT_COLUMN_MAX_VAR}: ${CHAT_COLUMN_MAX_REM.standard}rem;`);
  });

  it("对话视图：容器宽减内边距，再取档位上限与让位后宽度中较小的", () => {
    const rule = compact(block(scoped(THREAD_VIEW_ACTIVE_ATTR)));
    expect(rule).toContain("container-type: inline-size;");
    expect(rule).toContain(`${CHAT_COLUMN_PAD_VAR}: ${CHAT_COLUMN_INLINE_PAD_REM}rem;`);
    expect(rule).toContain(`${CHAT_NAV_GUTTER_VAR}: 0px;`);
    expect(rule).toContain(`${CHAT_COLUMN_CAP_VAR}: ${CHAT_COLUMN_MAX_REM.standard}rem;`);
    expect(rule).toContain(
      `${CHAT_COLUMN_AVAIL_VAR}: calc(100cqw - 2 * var(${CHAT_COLUMN_PAD_VAR}));`,
    );
    expect(rule).toContain(
      `${CHAT_COLUMN_MAX_VAR}: min( var(${CHAT_COLUMN_CAP_VAR}), calc(var(${CHAT_COLUMN_AVAIL_VAR}) - 2 * var(${CHAT_NAV_GUTTER_VAR})) );`,
    );
  });

  it("宽档只改上限（72rem），不改字号", () => {
    const rule = tierBlock("wide");
    expect(rule).toContain(`${CHAT_COLUMN_CAP_VAR}: ${CHAT_COLUMN_MAX_REM.wide}rem;`);
    expect(rule).not.toContain("font-size");
    expect(rule).not.toContain("--fs-");
  });

  it("铺满档：可用宽减两侧 max(clamp(24px, 3%, 64px), 导航让位)，不设上限", () => {
    const rule = compact(tierBlock("fill"));
    const { minPx, ratio, maxPx } = CHAT_FILL_MARGIN;
    expect({ minPx, ratio, maxPx }).toEqual({ minPx: 24, ratio: 0.03, maxPx: 64 });
    expect(rule).toContain(
      `${CHAT_COLUMN_MAX_VAR}: calc( var(${CHAT_COLUMN_AVAIL_VAR}) - 2 * max(clamp(${minPx}px, calc(var(${CHAT_COLUMN_AVAIL_VAR}) * ${ratio}), ${maxPx}px), var(${CHAT_NAV_GUTTER_VAR})) );`,
    );
    expect(rule).not.toContain("rem");
    expect(rule).not.toContain(CHAT_COLUMN_CAP_VAR);
    expect(rule).not.toContain("font-size");
  });

  it("container-type 只出现在显式标记的对话列容器上，不用通配的子元素选择器", () => {
    const withContainer = rules().filter((r) => /container-type\s*:/.test(r.body));
    expect(withContainer.map((r) => r.selector)).toEqual([scoped(THREAD_VIEW_ACTIVE_ATTR)]);
    for (const r of rules()) {
      if (!/--chat-(column|nav)-/.test(r.body) || r.selector === ":root") continue;
      expect(r.selector, r.selector).not.toContain(":not(");
      expect(r.selector, r.selector).toContain(container);
    }
  });

  it("输入框外层悬浮与居中两种都带容器类，悬浮时仍是 inset-x-0 定宽", () => {
    expect(composerOverlayClassName(true).split(" ")).toEqual(
      expect.arrayContaining(["absolute", "inset-x-0", "bottom-0", CHAT_COLUMN_CONTAINER_CLASS]),
    );
    expect(composerOverlayClassName(false)).toBe(CHAT_COLUMN_CONTAINER_CLASS);
  });

  it("没有已撤掉的「最宽」档", () => {
    expect(css).not.toContain(`[${CHAT_TIER_ATTR}="widest"]`);
  });

  it("问题导航让位 = 收起刻度宽 22 + 间距 8，只在挂了属性时打开", () => {
    expect(CHAT_NAV_GUTTER_PX).toBe(30);
    expect(block(scoped(CHAT_NAV_GUTTER_ATTR))).toContain(
      `${CHAT_NAV_GUTTER_VAR}: ${CHAT_NAV_GUTTER_PX}px;`,
    );
    const nav = block(".sd-questionNav");
    expect(nav).toContain(`--question-nav-collapsed-width: ${QUESTION_NAV_COLLAPSED_WIDTH_PX}px;`);
    expect(nav).toContain(`--question-nav-inline-gap: ${QUESTION_NAV_INLINE_GAP_PX}px;`);
  });

  it("对话字体只在带属性的对话根节点子树里替换；不再有对话字号覆盖", () => {
    expect(css).not.toContain("[data-chat-font-size]");
    expect(block(`[${CHAT_FONT_FAMILY_ATTR}] > :not([data-artifact-entry])`)).toContain(
      `font-family: var(${CHAT_FONT_FAMILY_VAR});`,
    );
    expect(root).not.toContain("--chat-fs-");
  });
});
