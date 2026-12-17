// @vitest-environment jsdom

import { fireEvent, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderUserContent } from "../../../../components/Chat/UserMessageContent";
import { buildChipCases } from "../__fixtures__/chipCases";
import { CHAT_CHIP_ATTR } from "../chatChipMarker";

const mocks = vi.hoisted(() => ({
  revealCodeReference: vi.fn(),
  revealOfficeReference: vi.fn(),
  revealContextReference: vi.fn(),
  revealExcerptSource: vi.fn(),
  revealTerminalRef: vi.fn(),
  revealAnnotationRef: vi.fn(),
  revealHtmlAnnotation: vi.fn(),
  openChatFile: vi.fn(() => Promise.resolve()),
  openWith: vi.fn(() => Promise.resolve({ kind: "system" })),
  revealInFilePanel: vi.fn(),
  requestAbilityFocus: vi.fn(),
}));

vi.mock("../../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/invoke")>()),
  invokeCmd: vi.fn().mockResolvedValue({ thumbnail_data_url: "data:image/png;base64,thumb" }),
}));
vi.mock("../../../../components/Chat/chatHelpers", () => ({
  fetchSkillList: () =>
    Promise.resolve([{ name: "pdf", description: "整理 PDF 文档", enabled: true }]),
  loadSkillCatalog: () =>
    Promise.resolve([
      { name: "pdf", description: "整理 PDF 文档", enabled: true, source: "builtin" },
    ]),
}));
vi.mock("../../../../components/editor/revealCodeReference", () => ({
  revealCodeReference: mocks.revealCodeReference,
}));
vi.mock("../../../../components/editor/revealOfficeReference", () => ({
  revealOfficeReference: mocks.revealOfficeReference,
}));
vi.mock("../../../../components/editor/revealContextReference", () => ({
  revealContextReference: mocks.revealContextReference,
}));
vi.mock("../../../side-ask/revealExcerpt", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../side-ask/revealExcerpt")>()),
  revealExcerptSource: mocks.revealExcerptSource,
}));
vi.mock("../../../terminal-workspace/selection/terminalRefChip", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../terminal-workspace/selection/terminalRefChip")
  >()),
  revealTerminalRef: mocks.revealTerminalRef,
}));
vi.mock("../../../editor/markdown-annotations/annotationRefChip", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../editor/markdown-annotations/annotationRefChip")
  >()),
  revealAnnotationRef: mocks.revealAnnotationRef,
}));
vi.mock("../../../editor/html-annotations/htmlAnnotationChip", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../editor/html-annotations/htmlAnnotationChip")>()),
  revealHtmlAnnotation: mocks.revealHtmlAnnotation,
}));
vi.mock("../../../chat-peek/openFromChat", () => ({ openChatFile: mocks.openChatFile }));
vi.mock("../../../open-with/openWith", () => ({ openWith: mocks.openWith }));
vi.mock("../../../chat-workspace/revealInFilePanel", () => ({
  revealInFilePanel: mocks.revealInFilePanel,
}));
vi.mock("../../../../stores/abilityFocusRequestStore", () => ({
  requestAbilityFocus: mocks.requestAbilityFocus,
}));

const CASES = buildChipCases(mocks);

const ALL_OPENERS = Object.values(mocks);

function renderInBubble(text: string) {
  const edit = vi.fn();
  render(
    <div onClick={edit}>
      <span>正文空白</span>
      {renderUserContent(`看下 ${text} 谢谢`)}
    </div>,
  );
  const chip = document.querySelector<HTMLElement>(`[${CHAT_CHIP_ATTR}]`);
  if (!chip) throw new Error("没有渲染出包裹");
  return { edit, chip };
}

beforeEach(() => {
  for (const fn of ALL_OPENERS) fn.mockClear();
});

// 与表里 opened 列挂钩的用例（双击 / Enter 打开）；通用交互见 UserMessageContent.chips.behavior.test.tsx。
describe.each(CASES)("气泡包裹：$name", ({ text, opened }) => {
  it(opened ? "双击打开或定位" : "双击什么也不做", () => {
    const { edit, chip } = renderInBubble(text);
    fireEvent.doubleClick(chip);
    expect(edit).not.toHaveBeenCalled();
    if (!opened) {
      for (const fn of ALL_OPENERS) expect(fn).not.toHaveBeenCalled();
      return;
    }
    expect(opened.fn).toHaveBeenCalledTimes(1);
    expect(opened.fn).toHaveBeenCalledWith(...opened.args);
  });

  it(opened ? "选中后按 Enter 等同双击" : "按 Enter 什么也不做", () => {
    const { chip } = renderInBubble(text);
    fireEvent.click(chip);
    fireEvent.keyDown(chip, { key: "Enter" });
    if (!opened) {
      for (const fn of ALL_OPENERS) expect(fn).not.toHaveBeenCalled();
      return;
    }
    expect(opened.fn).toHaveBeenCalledTimes(1);
    expect(opened.fn).toHaveBeenCalledWith(...opened.args);
  });
});
