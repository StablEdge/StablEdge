// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SkillChip } from "./UserMessageChips";
import { CHAT_CHIP_ATTR } from "../../features/chat/chips/chatChipMarker";

const mocks = vi.hoisted(() => ({
  requestAbilityFocus: vi.fn(),
  // 虚构的普通技能；「周报整理」只是来源标成企业的测试数据，不对应任何真实企业技能。
  catalog: [
    { name: "pdf", description: "整理 PDF 文档", enabled: true, source: "builtin" },
    { name: "weekly-notes", description: "周报整理", enabled: true, source: "enterprise_managed" },
    { name: "old-notes", description: "旧笔记", enabled: false, source: "upload" },
  ],
}));

vi.mock("./chatHelpers", () => ({
  fetchSkillList: () =>
    Promise.resolve([{ name: "pdf", description: "整理 PDF 文档", enabled: true }]),
  loadSkillCatalog: () => Promise.resolve(mocks.catalog),
}));
vi.mock("../../stores/abilityFocusRequestStore", () => ({
  requestAbilityFocus: mocks.requestAbilityFocus,
}));

function renderSkillInBubble(name = "pdf") {
  const edit = vi.fn();
  render(
    <div onClick={edit} onDoubleClick={edit}>
      <SkillChip name={name} />
    </div>,
  );
  const chip = document.querySelector<HTMLElement>(`[${CHAT_CHIP_ATTR}="skill"]`);
  if (!chip) throw new Error("没有渲染出技能包裹");
  return { edit, chip };
}

beforeEach(() => {
  mocks.requestAbilityFocus.mockClear();
});

describe("气泡包裹：技能悬停卡", () => {
  it("单击弹出名字和描述，点卡里的「在能力页查看」跳能力页，卡内点击不冒泡触发编辑", async () => {
    const { edit, chip } = renderSkillInBubble();
    fireEvent.click(chip);
    const card = await screen.findByTestId("skill-chip-card");
    expect(card).toHaveTextContent("pdf");
    await waitFor(() => expect(card).toHaveTextContent("整理 PDF 文档"));
    fireEvent.click(screen.getByRole("button", { name: /chip\.card\.viewInAbilities/ }));
    expect(mocks.requestAbilityFocus).toHaveBeenCalledWith("skill", "pdf");
    expect(edit).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByTestId("skill-chip-card")).toBeNull());
  });

  it("按 Esc 收起悬停卡", async () => {
    const { chip } = renderSkillInBubble();
    fireEvent.click(chip);
    await screen.findByTestId("skill-chip-card");
    fireEvent.keyDown(document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("skill-chip-card")).toBeNull());
  });

  it("悬停卡面板也带 data-chat-chip 标记，作为气泡撤回的兜底", async () => {
    const { chip } = renderSkillInBubble();
    fireEvent.click(chip);
    const card = await screen.findByTestId("skill-chip-card");
    expect(card.closest(`[${CHAT_CHIP_ATTR}="skill"]`)).not.toBeNull();
    await waitFor(() => expect(card).toHaveTextContent("整理 PDF 文档"));
  });

  it("悬停卡写「来源」一行（只写来源名）与「可用」", async () => {
    const { chip } = renderSkillInBubble("weekly-notes");
    fireEvent.click(chip);
    const card = await screen.findByTestId("skill-chip-card");
    await waitFor(() => expect(card).toHaveTextContent("周报整理"));
    expect(card).toHaveTextContent("chip.card.row.source");
    expect(card).toHaveTextContent(/source\.enterprise_managed/);
    expect(card).toHaveTextContent("chip.card.status.available");
    expect(chip.className).not.toContain("border-dashed");
  });

  it("停用的技能：包裹变虚线框 + circle-alert，卡里写「已停用」，「去启用」跳能力页", async () => {
    const { chip } = renderSkillInBubble("old-notes");
    await waitFor(() => expect(chip.className).toContain("border-dashed"));
    expect(chip.querySelector("[data-skill-off-icon]")).not.toBeNull();
    fireEvent.click(chip);
    const card = await screen.findByTestId("skill-chip-card");
    expect(card).toHaveTextContent("chip.card.status.skillDisabled");
    fireEvent.click(screen.getByRole("button", { name: /composer\.capMenu\.fix\.enable/ }));
    expect(mocks.requestAbilityFocus).toHaveBeenCalledWith("skill", "old-notes");
  });

  it("清单里找不到的不画虚线框，卡里写「已停用或已卸载」", async () => {
    const { chip } = renderSkillInBubble("nowhere");
    fireEvent.click(chip);
    const card = await screen.findByTestId("skill-chip-card");
    await waitFor(() => expect(card).toHaveTextContent("chip.card.status.skillMissing"));
    expect(chip.className).not.toContain("border-dashed");
    expect(card).not.toHaveTextContent("chip.card.row.source");
  });

  it("双击直接跳到能力页条目并收起卡片，不冒泡触发编辑", async () => {
    const { edit, chip } = renderSkillInBubble();
    fireEvent.click(chip);
    await screen.findByTestId("skill-chip-card");
    fireEvent.doubleClick(chip);
    expect(mocks.requestAbilityFocus).toHaveBeenCalledTimes(1);
    expect(mocks.requestAbilityFocus).toHaveBeenCalledWith("skill", "pdf");
    expect(edit).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByTestId("skill-chip-card")).toBeNull());
  });
});
