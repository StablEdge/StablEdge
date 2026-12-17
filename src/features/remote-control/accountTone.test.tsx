/**
 * 信号板配色（unslop 稿 11-07，Q394）：红只给断开，实心蓝只给断开卡的修复按钮；
 * 连接点实心 = 连通，空心 = 没配完，红 = 断开，淡 = 停用。
 */
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  ACTION_BTN_CLASS,
  ACTION_BTN_PRIMARY_CLASS,
} from "../../components/Skills/catalogCardStyles";
import type { AccountTag } from "./accountHealth";
import {
  cardActionClass,
  cardTagTone,
  connectionDotState,
  fixButtonClass,
  fixTextClass,
  isBrokenHealth,
} from "./accountTone";
import { ConnectionDot, IconWithDot } from "./ConnectionDot";
import { CONNECTION_DOT_STATE_CLASS } from "./connectionDotStyles";

const ALL_TAGS: AccountTag[] = [
  "ok",
  "attention",
  "setup",
  "expired",
  "unreachable",
  "connecting",
  "sendOnly",
  "disabled",
  "paused",
];
const BROKEN: AccountTag[] = ["attention", "expired", "unreachable"];

describe("accountTone · 按钮主次", () => {
  it("只有断开（缺凭据 / 登录失效 / 连不上）的修复按钮是主色，其余一律次按钮", () => {
    for (const tag of ALL_TAGS) {
      const expected = BROKEN.includes(tag) ? ACTION_BTN_PRIMARY_CLASS : ACTION_BTN_CLASS;
      expect(fixButtonClass({ tag }), tag).toBe(expected);
    }
    expect(fixButtonClass({ tag: null })).toBe(ACTION_BTN_CLASS);
  });

  it("未配完（选模型）不再是主色", () => {
    expect(fixButtonClass({ tag: "setup" })).toBe(ACTION_BTN_CLASS);
  });

  it("cardActionClass：修复断开 = 主色，新功能入口（开启手机端、配对）= 次按钮", () => {
    expect(cardActionClass(true)).toBe(ACTION_BTN_PRIMARY_CLASS);
    expect(cardActionClass(false)).toBe(ACTION_BTN_CLASS);
  });
});

describe("accountTone · 红只给断开", () => {
  it("isBrokenHealth 与状态标签的 bad 档一致", () => {
    for (const tag of ALL_TAGS) {
      expect(isBrokenHealth({ tag }), tag).toBe(BROKEN.includes(tag));
      expect(cardTagTone(tag) === "bad", tag).toBe(BROKEN.includes(tag));
    }
  });

  it("没配完、连接中的标签是普通灰，不再用蓝；停用 / 暂停是淡灰", () => {
    expect(cardTagTone("setup")).toBe("ok");
    expect(cardTagTone("connecting")).toBe("ok");
    expect(cardTagTone("ok")).toBe("ok");
    expect(cardTagTone("disabled")).toBe("off");
    expect(cardTagTone("paused")).toBe("off");
  });

  it("修复行文字：断开红，待放行 secondary，其余 subtle", () => {
    expect(fixTextClass({ tag: "expired", action: "rescan" })).toBe("text-danger");
    expect(fixTextClass({ tag: "ok", action: "approve" })).toBe("text-fg-secondary");
    expect(fixTextClass({ tag: "setup", action: "model" })).toBe("text-fg-subtle");
    expect(fixTextClass({ tag: "disabled", action: "enable" })).toBe("text-fg-subtle");
  });
});

describe("连接点", () => {
  it("状态映射：连通实心、没配完空心、断开红、停用淡、暂停不画", () => {
    expect(connectionDotState({ tag: "ok" })).toBe("solid");
    expect(connectionDotState({ tag: "sendOnly" })).toBe("solid");
    expect(connectionDotState({ tag: "setup" })).toBe("hollow");
    expect(connectionDotState({ tag: "connecting" })).toBe("hollow");
    for (const tag of BROKEN) expect(connectionDotState({ tag }), tag).toBe("broken");
    expect(connectionDotState({ tag: "disabled" })).toBe("off");
    expect(connectionDotState({ tag: "paused" })).toBeNull();
    expect(connectionDotState({ tag: null })).toBeNull();
  });

  it("只有断开的点是 danger，只有「接收中」是 brand", () => {
    const classes = Object.entries(CONNECTION_DOT_STATE_CLASS);
    expect(classes.filter(([, c]) => c.includes("danger")).map(([k]) => k)).toEqual(["broken"]);
    expect(classes.filter(([, c]) => c.includes("brand")).map(([k]) => k)).toEqual(["live"]);
    expect(CONNECTION_DOT_STATE_CLASS.hollow).toContain("border");
  });

  it("叠在图标块右下角，外圈描卡片底色；不给状态时不画", () => {
    const { container, rerender } = render(
      <IconWithDot state="broken">
        <span>icon</span>
      </IconWithDot>,
    );
    const dot = container.querySelector("[data-connection-dot]");
    expect(dot?.getAttribute("data-connection-dot")).toBe("broken");
    expect(dot?.className).toContain("absolute");
    expect(dot?.className).toContain("ring-surface-elevated");
    expect(dot).toHaveAttribute("aria-hidden", "true");
    rerender(
      <IconWithDot state={null}>
        <span>icon</span>
      </IconWithDot>,
    );
    expect(container.querySelector("[data-connection-dot]")).toBeNull();
  });

  it("带说明时可被读屏读到，且不做任何动画", () => {
    const { getByRole } = render(<ConnectionDot state="live" label="接收中" />);
    const dot = getByRole("img", { name: "接收中" });
    expect(dot.className).not.toMatch(/animate-/);
  });
});
