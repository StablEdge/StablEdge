// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from "vitest";
import type { CapabilityRef } from "../../../../entities/chat";
import { insertCapabilityAtTrigger } from "./capabilityInsert";
import { CAPABILITY_REF_DATA_ATTR } from "./constants";

const CLI: CapabilityRef = { kind: "cli", title: "gh", target: "gh" };

function editable(text: string, caret: number): { el: HTMLDivElement; node: Text } {
  const el = document.createElement("div");
  el.contentEditable = "true";
  const node = document.createTextNode(text);
  el.append(node);
  document.body.append(el);
  const range = document.createRange();
  range.setStart(node, caret);
  range.collapse(true);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
  return { el, node };
}

beforeEach(() => {
  document.body.replaceChildren();
});

describe("insertCapabilityAtTrigger", () => {
  it("把「/过滤词」换成包裹，后面补空格，光标落在空格之后", () => {
    const { el } = editable("用 /cli:g 跑一下", 8);
    expect(insertCapabilityAtTrigger(el, CLI)).toBe(true);
    const chip = el.querySelector(`[${CAPABILITY_REF_DATA_ATTR}]`);
    expect(chip).not.toBeNull();
    expect(el.childNodes[0].textContent).toBe("用 ");
    expect(chip?.nextSibling?.textContent).toBe("  跑一下");
    const range = window.getSelection()?.getRangeAt(0);
    expect(range?.startContainer).toBe(chip?.nextSibling);
    expect(range?.startOffset).toBe(1);
  });

  it("触发词在开头时整段文本换成包裹 + 空格", () => {
    const { el } = editable("/gh", 3);
    expect(insertCapabilityAtTrigger(el, CLI)).toBe(true);
    expect(el.firstChild).toBe(el.querySelector(`[${CAPABILITY_REF_DATA_ATTR}]`));
    expect(el.lastChild?.textContent).toBe(" ");
  });

  it("光标前没有触发词时不插", () => {
    const { el } = editable("没有斜杠", 4);
    expect(insertCapabilityAtTrigger(el, CLI)).toBe(false);
    expect(el.querySelector(`[${CAPABILITY_REF_DATA_ATTR}]`)).toBeNull();
  });
});
