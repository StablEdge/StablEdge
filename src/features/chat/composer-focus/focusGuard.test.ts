// @vitest-environment jsdom
/**
 * 输入框聚焦的判定：弹层、别的编辑区、组字 / 重锚、显示与否各自给出什么结论。
 */
import { afterEach, describe, expect, it } from "vitest";
import { OFFICE_EDITOR_ATTR } from "../../office-save/constants";
import { COMPOSER_FOCUS_MODE, COMPOSER_FOCUS_VERDICT, type ComposerFocusMode } from "./constants";
import {
  findBlockingLayer,
  isFocusIdle,
  isFocusOccupied,
  judgeComposerFocus,
  type ComposerFocusContext,
} from "./focusGuard";
import { makeMonacoInput, openModal, testIsDisplayed } from "./composerFocusTestUtils";

function makeEditable(): HTMLDivElement {
  const el = document.createElement("div");
  el.setAttribute("contenteditable", "true");
  el.textContent = "草稿";
  document.body.appendChild(el);
  return el;
}

function append<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
  document.body.appendChild(el);
  return el;
}

function judge(
  target: HTMLElement,
  mode: ComposerFocusMode,
  overrides: Partial<ComposerFocusContext> = {},
) {
  return judgeComposerFocus({
    doc: document,
    target,
    mode,
    composing: false,
    reanchoring: false,
    isDisplayed: testIsDisplayed,
    ...overrides,
  });
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("findBlockingLayer", () => {
  it.each([
    ["模态弹窗", { role: "dialog", "aria-modal": "true" }],
    ["确认框", { role: "alertdialog" }],
    ["菜单", { role: "menu" }],
    ["下拉列表", { role: "listbox" }],
    ["antd 下拉", { class: "ant-dropdown" }],
    ["antd 选择器下拉", { class: "ant-select-dropdown" }],
    ["antd 日期下拉", { class: "ant-picker-dropdown" }],
    ["antd 抽屉", { class: "ant-drawer ant-drawer-open" }],
  ])("%s 显示着就挡住", (_label, attrs) => {
    const layer = append("div", attrs);
    expect(findBlockingLayer(document, testIsDisplayed)).toBe(layer);
  });

  it("关着（留在 DOM 里但不显示）的弹层不挡", () => {
    append("div", { role: "menu", hidden: "" });
    append("div", { class: "ant-dropdown", hidden: "" });
    expect(findBlockingLayer(document, testIsDisplayed)).toBeNull();
  });

  it("没有弹层为 null", () => {
    append("div", { class: "sidebar" });
    expect(findBlockingLayer(document, testIsDisplayed)).toBeNull();
  });
});

describe("isFocusIdle", () => {
  it("焦点在 body 上算空着", () => {
    expect(isFocusIdle(document)).toBe(true);
  });

  it("焦点在按钮上不算空着", () => {
    append("button").focus();
    expect(isFocusIdle(document)).toBe(false);
  });
});

describe("isFocusOccupied", () => {
  it.each([
    ["文本框", () => append("input", { type: "text" })],
    ["文本域", () => append("textarea")],
    ["Monaco 隐藏输入区", () => makeMonacoInput()],
    ["别的 contenteditable", () => makeEditable()],
    ["插件 iframe", () => append("iframe")],
    ["Office 编辑器", () => append("div", { [OFFICE_EDITOR_ATTR]: "", tabindex: "0" })],
  ])("焦点在%s里算被占着", (_label, make) => {
    const composer = makeEditable();
    expect(isFocusOccupied(make(), composer)).toBe(true);
  });

  it("按钮、body、输入框自己不算被占着", () => {
    const composer = makeEditable();
    expect(isFocusOccupied(append("button"), composer)).toBe(false);
    expect(isFocusOccupied(document.body, composer)).toBe(false);
    expect(isFocusOccupied(composer, composer)).toBe(false);
    expect(isFocusOccupied(null, composer)).toBe(false);
  });
});

describe("judgeComposerFocus", () => {
  it("条件都满足时聚焦", () => {
    const composer = makeEditable();
    expect(judge(composer, COMPOSER_FOCUS_MODE.SWITCH)).toBe(COMPOSER_FOCUS_VERDICT.APPLY);
    expect(judge(composer, COMPOSER_FOCUS_MODE.RESTORE)).toBe(COMPOSER_FOCUS_VERDICT.APPLY);
  });

  it("焦点已在输入框里：什么都不做", () => {
    const composer = makeEditable();
    composer.focus();
    expect(judge(composer, COMPOSER_FOCUS_MODE.SWITCH)).toBe(COMPOSER_FOCUS_VERDICT.DONE);
  });

  it("输入框已卸载或只读：放弃", () => {
    const detached = makeEditable();
    detached.remove();
    expect(judge(detached, COMPOSER_FOCUS_MODE.SWITCH)).toBe(COMPOSER_FOCUS_VERDICT.DROP);
    const readonly = makeEditable();
    readonly.setAttribute("contenteditable", "false");
    expect(judge(readonly, COMPOSER_FOCUS_MODE.SWITCH)).toBe(COMPOSER_FOCUS_VERDICT.DROP);
  });

  it("组字中、重锚中：等，即使焦点在别的输入框里", () => {
    const composer = makeEditable();
    append("input", { type: "text" }).focus();
    expect(judge(composer, COMPOSER_FOCUS_MODE.SWITCH, { composing: true })).toBe(
      COMPOSER_FOCUS_VERDICT.WAIT,
    );
    expect(judge(composer, COMPOSER_FOCUS_MODE.RESTORE, { reanchoring: true })).toBe(
      COMPOSER_FOCUS_VERDICT.WAIT,
    );
  });

  it("切换：焦点在别的编辑区里放弃，在按钮上照样聚焦", () => {
    const composer = makeEditable();
    makeMonacoInput().focus();
    expect(judge(composer, COMPOSER_FOCUS_MODE.SWITCH)).toBe(COMPOSER_FOCUS_VERDICT.DROP);
    append("button").focus();
    expect(judge(composer, COMPOSER_FOCUS_MODE.SWITCH)).toBe(COMPOSER_FOCUS_VERDICT.APPLY);
  });

  it("切回窗口：焦点停在任何元素上（哪怕是按钮）都放弃", () => {
    const composer = makeEditable();
    append("button").focus();
    expect(judge(composer, COMPOSER_FOCUS_MODE.RESTORE)).toBe(COMPOSER_FOCUS_VERDICT.DROP);
  });

  it("弹层开着、输入框还没显示：等", () => {
    const composer = makeEditable();
    const modal = openModal();
    expect(judge(composer, COMPOSER_FOCUS_MODE.SWITCH)).toBe(COMPOSER_FOCUS_VERDICT.WAIT);
    modal.remove();
    composer.hidden = true;
    expect(judge(composer, COMPOSER_FOCUS_MODE.SWITCH)).toBe(COMPOSER_FOCUS_VERDICT.WAIT);
  });
});
