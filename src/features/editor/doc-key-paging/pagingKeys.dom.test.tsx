import { afterEach, describe, expect, it } from "vitest";
import { PAGE_STEP } from "./constants";
import { blockedByModal, isTextEntryElement, pagingStepFor, targetOwnsKey } from "./pagingKeys";

function mount(html: string): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = html;
  document.body.appendChild(host);
  return host;
}

function keydown(target: Element, key: string): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  Object.defineProperty(event, "target", { value: target });
  return event;
}

afterEach(() => {
  (document.activeElement as HTMLElement | null)?.blur();
  document.body.innerHTML = "";
});

describe("target classification", () => {
  it("treats inputs, selects, textboxes and editable regions as text entry", () => {
    const host = mount(
      '<input id="i"/><textarea id="t"></textarea><select id="s"></select>' +
        '<div contenteditable="true"><span id="inner">x</span></div>' +
        '<div role="textbox"><span id="tb"></span></div>' +
        '<div contenteditable="false" id="off"></div><div id="plain"></div>',
    );
    for (const id of ["i", "t", "s", "inner", "tb"]) {
      expect(isTextEntryElement(host.querySelector(`#${id}`))).toBe(true);
    }
    expect(isTextEntryElement(host.querySelector("#off"))).toBe(false);
    expect(isTextEntryElement(host.querySelector("#plain"))).toBe(false);
    expect(isTextEntryElement(null)).toBe(false);
  });

  it("keeps arrow keys for composite widgets and Space for buttons", () => {
    const host = mount(
      '<div role="listbox"><div id="opt" role="option"></div></div>' +
        '<button id="b"></button><div id="plain"></div>',
    );
    expect(targetOwnsKey(host.querySelector("#opt"), "ArrowDown")).toBe(true);
    expect(targetOwnsKey(host.querySelector("#b"), " ")).toBe(true);
    expect(targetOwnsKey(host.querySelector("#b"), "ArrowRight")).toBe(false);
    expect(targetOwnsKey(host.querySelector("#plain"), " ")).toBe(false);
    expect(targetOwnsKey(window, "ArrowRight")).toBe(false);
  });
});

describe("blockedByModal", () => {
  it("only blocks when an open modal does not contain the preview", () => {
    const host = mount('<div id="doc"></div>');
    const doc = host.querySelector("#doc") as HTMLElement;
    expect(blockedByModal(doc)).toBe(false);

    const modal = mount('<div role="dialog" aria-modal="true"><div id="inner"></div></div>');
    expect(blockedByModal(modal.querySelector("#inner") as HTMLElement)).toBe(false);
    expect(blockedByModal(doc)).toBe(true);
  });
});

describe("pagingStepFor", () => {
  it("returns null without a container", () => {
    const event = keydown(document.body, "ArrowRight");
    expect(pagingStepFor(event, { container: null, hovered: true })).toBeNull();
  });

  it("ignores events that someone already handled", () => {
    const host = mount('<div id="doc" tabindex="0"></div>');
    const doc = host.querySelector("#doc") as HTMLElement;
    doc.focus();
    const event = keydown(doc, "ArrowRight");
    expect(pagingStepFor(event, { container: doc, hovered: false })).toBe(PAGE_STEP.NEXT);
    event.preventDefault();
    expect(pagingStepFor(event, { container: doc, hovered: false })).toBeNull();
  });

  it("focus elsewhere wins over hover", () => {
    const host = mount('<div id="doc"></div><button id="other"></button>');
    const doc = host.querySelector("#doc") as HTMLElement;
    const other = host.querySelector("#other") as HTMLElement;
    other.focus();
    const event = keydown(other, "ArrowRight");
    expect(pagingStepFor(event, { container: doc, hovered: true })).toBeNull();
  });
});
