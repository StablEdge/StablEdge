import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CATALOG_CARD_CELL_CLASS } from "../../../components/Skills/catalogCardStyles";
import type { PowerPack } from "../../../platform/powerPack";
import { useAbilityFocusRequestStore } from "../../../stores/abilityFocusRequestStore";
import { PACK_MEMBER_KIND, PACK_SOURCE_USER } from "../../chat/power-pack/constants";
import { resetPowerPackStore } from "../../chat/power-pack/powerPackStore";
import { AbilityLoadedSection } from "../../skills/AbilityLoadedSection";
import { PowerPackLoadedSection } from "./PowerPackLoadedSection";

const mocks = vi.hoisted(() => ({ list: vi.fn() }));

vi.mock("../../../platform/powerPack", () => ({ listPowerPacks: mocks.list }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
// 「全部」里另两个自带数据源的区块走宿主命令与事件；本文件只看能力合集这一段。
vi.mock("../mcp/McpLoadedSection", () => ({ McpLoadedSection: () => null }));
vi.mock("../cli/CliLoadedSection", () => ({ CliLoadedSection: () => null }));
// 「全部」里的插件段只在开放插件的系统上挂：宿主平台固定成非 Linux，在哪种系统上跑结果都一样。
vi.mock("../../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/hostPlatform")>()),
  isLinuxHost: () => false,
}));
// 编辑弹窗自己读候选成员（Skill / 合集 / 知识库）；这里只看它有没有就地打开、打开的是哪一包。
vi.mock("./PowerPackEditDialog", () => ({
  PowerPackEditDialog: ({ pack }: { pack: PowerPack | null }) => (
    <div data-testid="power-pack-edit-dialog">{pack?.packId}</div>
  ),
}));

function pack(packId: string, name: string): PowerPack {
  return {
    packId,
    name,
    icon: null,
    description: "",
    version: 1,
    source: PACK_SOURCE_USER,
    sourceRef: null,
    isPrivate: false,
    pinned: false,
    createdAt: 0,
    updatedAt: 0,
    members: [{ kind: PACK_MEMBER_KIND.SKILL, target: "docx", title: "docx", installHint: null }],
  };
}

const PACKS = [pack("p-weekly", "周报三件套"), pack("p-research", "调研")];

function renderAll(filter: "all" | "skills" = "all") {
  render(
    <AbilityLoadedSection
      filter={filter}
      loading={false}
      hasSkills
      skillsGrid={<div>skills-grid</div>}
      pluginSection={<div>plugin-section</div>}
      mcpSection={<div>mcp-section</div>}
    />,
  );
}

const cardIds = () =>
  screen.getAllByTestId("power-pack-card").map((card) => card.getAttribute("data-pack-id"));

describe("PowerPackLoadedSection", () => {
  beforeEach(() => {
    mocks.list.mockReset();
    resetPowerPackStore();
    useAbilityFocusRequestStore.getState().clearRequest();
  });

  it("「全部」视图有能力合集段：标题与卡片齐全，排在技能之后、插件之前，卡片带 ⋯", async () => {
    mocks.list.mockResolvedValue(PACKS);
    renderAll();
    const section = await screen.findByTestId("power-pack-loaded-section");
    expect(within(section).getByText("powerPack.tab")).toBeInTheDocument();
    expect(cardIds()).toEqual(["p-weekly", "p-research"]);
    expect(within(section).getByText("周报三件套")).toBeInTheDocument();
    expect(within(section).queryByText("powerPack.card.edit")).toBeNull();
    expect(within(section).getAllByTestId("power-pack-more-menu")).toHaveLength(PACKS.length);
    for (const card of screen.getAllByTestId("power-pack-card")) {
      expect(card).toHaveClass(...CATALOG_CARD_CELL_CLASS.split(" "));
    }
    const follows = Node.DOCUMENT_POSITION_FOLLOWING;
    const skills = screen.getByText("skills-grid");
    const plugins = screen.getByText("plugin-section");
    expect(skills.compareDocumentPosition(section) & follows).toBeTruthy();
    expect(section.compareDocumentPosition(plugins) & follows).toBeTruthy();
  });

  it("列表为空时整块不渲染，也不给空态", async () => {
    mocks.list.mockResolvedValue([]);
    const { container } = render(<PowerPackLoadedSection />);
    await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(1));
    await act(async () => undefined);
    expect(container.innerHTML).toBe("");
  });

  it("还没读到清单时不渲染", () => {
    mocks.list.mockReturnValue(new Promise(() => undefined));
    const { container } = render(<PowerPackLoadedSection />);
    expect(container.innerHTML).toBe("");
  });

  it("点卡片就地打开这一包的编辑弹窗，不再发聚焦请求跳页", async () => {
    mocks.list.mockResolvedValue(PACKS);
    renderAll();
    const section = await screen.findByTestId("power-pack-loaded-section");
    fireEvent.click(within(section).getByRole("button", { name: "调研" }));
    expect(screen.getByTestId("power-pack-edit-dialog")).toHaveTextContent("p-research");
    expect(useAbilityFocusRequestStore.getState().request).toBeNull();
  });

  it("⋯ 菜单齐全：编辑 / 置顶 / 复制 / 导出 / 删除，选「编辑」同样就地打开", async () => {
    mocks.list.mockResolvedValue(PACKS);
    renderAll();
    const section = await screen.findByTestId("power-pack-loaded-section");
    fireEvent.click(within(section).getAllByTestId("power-pack-more-menu")[0]);
    const ids = screen
      .getAllByRole("menuitem")
      .map((item) => item.getAttribute("data-menu-item-id"));
    expect(ids).toEqual(["edit", "pin", "duplicate", "export", "delete"]);
    expect(screen.queryByTestId("power-pack-edit-dialog")).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "powerPack.card.edit" }));
    expect(screen.getByTestId("power-pack-edit-dialog")).toHaveTextContent("p-weekly");
  });

  it("只在「全部」里出现，技能筛选下不挂载", async () => {
    mocks.list.mockResolvedValue(PACKS);
    renderAll("skills");
    await act(async () => undefined);
    expect(screen.queryByTestId("power-pack-loaded-section")).toBeNull();
    expect(mocks.list).not.toHaveBeenCalled();
  });
});
