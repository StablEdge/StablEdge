// @vitest-environment jsdom

import { fireEvent, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderUserContent } from "../../../../components/Chat/UserMessageContent";
import { buildChipCases } from "../__fixtures__/chipCases";
import {
  CHAT_CHIP_ATTR,
  CHAT_CHIP_SELECTED_ATTR,
  CHAT_CHIP_SELECTED_CLASS,
} from "../chatChipMarker";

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

// 与 opened 列无关的通用交互（标记 / 单击选中 / 取消选中）；打开类用例见 UserMessageContent.chips.cases.test.tsx。
describe.each(CASES)("气泡包裹：$name", ({ text, kind }) => {
  it("打上 data-chat-chip 标记", () => {
    const { chip } = renderInBubble(text);
    expect(chip).toHaveAttribute(CHAT_CHIP_ATTR, kind);
    expect(document.querySelectorAll(`[${CHAT_CHIP_ATTR}="${kind}"]`)).toHaveLength(1);
  });

  it("单击只选中：不冒泡触发气泡撤回 / 编辑，也不打开", () => {
    const { edit, chip } = renderInBubble(text);
    fireEvent.click(chip);
    expect(edit).not.toHaveBeenCalled();
    expect(chip).toHaveAttribute(CHAT_CHIP_SELECTED_ATTR);
    expect(chip.className).toContain(CHAT_CHIP_SELECTED_CLASS);
    for (const fn of ALL_OPENERS) expect(fn).not.toHaveBeenCalled();
  });

  it("失焦或按 Esc 取消选中", () => {
    const { chip } = renderInBubble(text);
    fireEvent.click(chip);
    fireEvent.blur(chip);
    expect(chip).not.toHaveAttribute(CHAT_CHIP_SELECTED_ATTR);
    fireEvent.click(chip);
    fireEvent.keyDown(chip, { key: "Escape" });
    expect(chip).not.toHaveAttribute(CHAT_CHIP_SELECTED_ATTR);
  });
});

// 技能悬停卡的内容 / 收起 / 卡内「打开」见 components/Chat/UserMessageChips.test.tsx。
