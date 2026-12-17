/**
 * Office 编辑器的键盘落脚点：落脚点的查找顺序、悬空焦点的归还、不抢别处的焦点。
 */
import { afterEach, describe, expect, it } from "vitest";
import { OFFICE_EDITOR_ATTR, OFFICE_FOCUS_HOME_ATTR } from "./constants";
import {
  captureOfficeFocus,
  focusOfficeEditorHome,
  officeEditorOf,
  officeFocusHomeProps,
  restoreOfficeFocus,
} from "./officeEditorFocus";

function mount(html: string): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = html;
  document.body.appendChild(host);
  return host;
}

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
}

afterEach(() => {
  (document.activeElement as HTMLElement | null)?.blur();
  document.body.innerHTML = "";
});

describe("officeEditorOf", () => {
  it("从编辑器里的任意节点找到根节点；编辑器外和 null 返回 null", () => {
    mount(
      `<div id="root" ${OFFICE_EDITOR_ATTR}><p><span id="in"></span></p></div><i id="out"></i>`,
    );
    expect(officeEditorOf(byId("in"))).toBe(byId("root"));
    expect(officeEditorOf(byId("root"))).toBe(byId("root"));
    expect(officeEditorOf(byId("out"))).toBeNull();
    expect(officeEditorOf(null)).toBeNull();
  });
});

describe("focusOfficeEditorHome", () => {
  it("标记属性与导出的 props 一致", () => {
    expect(officeFocusHomeProps).toEqual({ [OFFICE_FOCUS_HOME_ATTR]: "" });
  });

  it("带标记的节点优先于可聚焦的根节点和别的可聚焦容器", () => {
    mount(
      `<div id="root" ${OFFICE_EDITOR_ATTR} tabindex="-1">` +
        `<div id="first" tabindex="0"></div>` +
        `<div id="home" tabindex="0" ${OFFICE_FOCUS_HOME_ATTR}></div>` +
        `</div>`,
    );
    expect(focusOfficeEditorHome(byId("root"))).toBe(true);
    expect(document.activeElement).toBe(byId("home"));
  });

  it("没有标记时落到可聚焦的根节点（DOCX）", () => {
    mount(
      `<div id="root" ${OFFICE_EDITOR_ATTR} tabindex="-1"><div id="in" tabindex="0"></div></div>`,
    );
    expect(focusOfficeEditorHome(byId("root"))).toBe(true);
    expect(document.activeElement).toBe(byId("root"));
  });

  it("根节点不可聚焦时落到里面第一个可聚焦的容器（PPTX 翻页根节点 / XLSX 表格）", () => {
    mount(
      `<div id="root" ${OFFICE_EDITOR_ATTR}>` +
        `<button id="save" type="button">save</button>` +
        `<input id="formula" />` +
        `<div id="paging" tabindex="0"><div id="thumb" tabindex="0"></div></div>` +
        `</div>`,
    );
    expect(focusOfficeEditorHome(byId("root"))).toBe(true);
    expect(document.activeElement).toBe(byId("paging"));
  });

  it("找不到落脚点、编辑器已卸载或为 null 时不动焦点", () => {
    mount(`<div id="root" ${OFFICE_EDITOR_ATTR}><button id="b" type="button">b</button></div>`);
    byId("b").focus();
    expect(focusOfficeEditorHome(byId("root"))).toBe(false);
    expect(document.activeElement).toBe(byId("b"));

    const detached = document.createElement("div");
    detached.setAttribute("tabindex", "-1");
    expect(focusOfficeEditorHome(detached)).toBe(false);
    expect(focusOfficeEditorHome(null)).toBe(false);
    expect(document.activeElement).toBe(byId("b"));
  });
});

describe("captureOfficeFocus / restoreOfficeFocus", () => {
  const EDITOR =
    `<div id="root" ${OFFICE_EDITOR_ATTR}>` +
    `<textarea id="note"></textarea>` +
    `<div id="page" tabindex="0"><div id="para" tabindex="0" contenteditable="true"></div></div>` +
    `</div>` +
    `<input id="chat" />`;

  it("焦点不在 Office 编辑器里时不记录", () => {
    mount(EDITOR);
    expect(captureOfficeFocus()).toBeNull();
    byId("chat").focus();
    expect(captureOfficeFocus()).toBeNull();
  });

  it("原来在输入框里：失焦后回到同一个输入框", () => {
    mount(EDITOR);
    const note = byId<HTMLTextAreaElement>("note");
    note.focus();
    const anchor = captureOfficeFocus();
    expect(anchor?.editor).toBe(byId("root"));
    expect(anchor?.input).toBe(note);
    note.blur();
    expect(document.activeElement).toBe(document.body);
    restoreOfficeFocus(anchor);
    expect(document.activeElement).toBe(note);
  });

  it("原来在段落里：失焦后落到落脚点，不回到段落", () => {
    mount(EDITOR);
    const para = byId("para");
    para.focus();
    const anchor = captureOfficeFocus();
    expect(anchor?.input).toBeNull();
    para.blur();
    restoreOfficeFocus(anchor);
    expect(document.activeElement).toBe(byId("page"));
  });

  it("原来的输入框已经卸载：落到落脚点", () => {
    mount(EDITOR);
    const note = byId("note");
    note.focus();
    const anchor = captureOfficeFocus();
    note.remove();
    restoreOfficeFocus(anchor);
    expect(document.activeElement).toBe(byId("page"));
  });

  it("焦点已经在别处时不抢；没有记录时什么都不做", () => {
    mount(EDITOR);
    byId("para").focus();
    const anchor = captureOfficeFocus();
    byId("chat").focus();
    restoreOfficeFocus(anchor);
    expect(document.activeElement).toBe(byId("chat"));

    byId("chat").blur();
    restoreOfficeFocus(null);
    expect(document.activeElement).toBe(document.body);
  });

  it("焦点停在本编辑器里已禁用的按钮上也算悬空；编辑器外的禁用控件不管", () => {
    mount(
      `<div id="root" ${OFFICE_EDITOR_ATTR}>` +
        `<button id="undo" type="button">undo</button>` +
        `<div id="page" tabindex="0"></div>` +
        `</div>` +
        `<button id="send" type="button">send</button>`,
    );
    const undo = byId<HTMLButtonElement>("undo");
    undo.focus();
    const anchor = captureOfficeFocus();
    restoreOfficeFocus(anchor);
    expect(document.activeElement).toBe(undo);

    undo.disabled = true;
    restoreOfficeFocus(anchor);
    expect(document.activeElement).toBe(byId("page"));

    const send = byId<HTMLButtonElement>("send");
    send.focus();
    send.disabled = true;
    restoreOfficeFocus(anchor);
    expect(document.activeElement).not.toBe(byId("page"));
  });

  it("编辑器已经卸载：不动焦点", () => {
    const host = mount(EDITOR);
    byId("para").focus();
    const anchor = captureOfficeFocus();
    host.remove();
    restoreOfficeFocus(anchor);
    expect(document.activeElement).toBe(document.body);
  });
});
