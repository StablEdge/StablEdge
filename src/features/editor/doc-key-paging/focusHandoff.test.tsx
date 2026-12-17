import { afterEach, describe, expect, it, vi } from "vitest";
import { DOC_PAGING_FOCUS_ROOT_ATTR } from "./constants";
import {
  canTakeFocusOnHover,
  canTakeFocusOnOpen,
  focusDocumentFrame,
  leaveEditingToPagingRoot,
} from "./focusHandoff";

function mount(html: string): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = html;
  document.body.appendChild(host);
  return host;
}

afterEach(() => {
  (document.activeElement as HTMLElement | null)?.blur();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("leaveEditingToPagingRoot", () => {
  it("blurs the editable (so it commits) and focuses the nearest paging root", () => {
    const host = mount(
      `<div id="root" tabindex="0" ${DOC_PAGING_FOCUS_ROOT_ATTR}>` +
        '<div id="edit" tabindex="0" contenteditable="true">x</div></div>',
    );
    const edit = host.querySelector("#edit") as HTMLElement;
    const onBlur = vi.fn();
    edit.addEventListener("blur", onBlur);
    edit.focus();
    leaveEditingToPagingRoot(edit);
    expect(onBlur).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(host.querySelector("#root"));
  });

  it("just blurs when there is no paging root", () => {
    const host = mount('<div id="edit" tabindex="0" contenteditable="true">x</div>');
    const edit = host.querySelector("#edit") as HTMLElement;
    edit.focus();
    leaveEditingToPagingRoot(edit);
    expect(document.activeElement).toBe(document.body);
  });
});

describe("focus guards", () => {
  it("opening a document never takes focus away from text entry", () => {
    const host = mount('<textarea id="t"></textarea><button id="b"></button>');
    expect(canTakeFocusOnOpen(host.querySelector("#t"))).toBe(false);
    expect(canTakeFocusOnOpen(host.querySelector("#b"))).toBe(true);
    expect(canTakeFocusOnOpen(document.body)).toBe(true);
  });

  it("hovering only takes focus when no control holds it", () => {
    const host = mount('<button id="b"></button>');
    expect(canTakeFocusOnHover(document.body)).toBe(true);
    expect(canTakeFocusOnHover(null)).toBe(true);
    expect(canTakeFocusOnHover(host.querySelector("#b"))).toBe(false);
  });
});

describe("focusDocumentFrame", () => {
  it("focuses the iframe and the viewer embed inside a same-origin frame", () => {
    const host = mount('<iframe id="f"></iframe>');
    const frame = host.querySelector("#f") as HTMLIFrameElement;
    const frameWin = frame.contentWindow;
    if (frameWin) vi.spyOn(frameWin, "focus").mockImplementation(() => {});
    const embed = frame.contentDocument?.createElement("embed");
    const embedFocus = vi.fn();
    if (embed) {
      embed.focus = embedFocus;
      frame.contentDocument?.body.appendChild(embed);
    }
    focusDocumentFrame(frame);
    expect(document.activeElement).toBe(frame);
    expect(embedFocus).toHaveBeenCalledOnce();
  });

  it("ignores a missing frame", () => {
    expect(() => focusDocumentFrame(null)).not.toThrow();
  });
});
