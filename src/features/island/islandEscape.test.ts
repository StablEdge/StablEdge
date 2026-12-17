/**
 * 胶囊 Esc 优先级：列表 / 菜单 / 重命名开着时只关最上面那层，胶囊不收起；都没开时才收起。
 *
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  islandEscapeLayerCount,
  pushIslandEscapeLayer,
  shouldCollapseOnEscape,
} from "./islandEscape";

/** 模拟胶囊挂在 window 冒泡阶段的 Esc 监听，记录它是否会收起。 */
function pressEscape(target: EventTarget = document.body): boolean {
  let collapsed = false;
  const capsule = (e: KeyboardEvent) => {
    if (shouldCollapseOnEscape(e)) collapsed = true;
  };
  window.addEventListener("keydown", capsule);
  // 真实按键的 keydown 可取消；不带 cancelable 时 preventDefault 不生效。
  const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  window.removeEventListener("keydown", capsule);
  return collapsed;
}

const pops: Array<() => void> = [];
afterEach(() => {
  pops.splice(0).forEach((pop) => pop());
});

describe("island Escape priority", () => {
  it("collapses the capsule when no list / menu / rename is open", () => {
    expect(islandEscapeLayerCount()).toBe(0);
    expect(pressEscape()).toBe(true);
  });

  it("closes only the topmost layer and keeps the capsule open", () => {
    const closeList = vi.fn();
    const closeMenu = vi.fn();
    pops.push(pushIslandEscapeLayer(closeList));
    pops.push(pushIslandEscapeLayer(closeMenu));

    expect(pressEscape()).toBe(false);
    expect(closeMenu).toHaveBeenCalledTimes(1);
    expect(closeList).not.toHaveBeenCalled();

    pops.pop()?.();
    expect(pressEscape()).toBe(false);
    expect(closeList).toHaveBeenCalledTimes(1);

    pops.pop()?.();
    expect(islandEscapeLayerCount()).toBe(0);
    expect(pressEscape()).toBe(true);
  });

  it("still hands Escape inside inputs to the input (rename / composer)", () => {
    const input = document.createElement("input");
    document.body.appendChild(input);
    expect(pressEscape(input)).toBe(false);
    input.remove();
  });

  it("ignores other keys and IME composition", () => {
    const close = vi.fn();
    pops.push(pushIslandEscapeLayer(close));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true }));
    expect(close).not.toHaveBeenCalled();
  });
});
