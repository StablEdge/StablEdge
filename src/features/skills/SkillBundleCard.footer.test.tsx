import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillInfo } from "../../components/Skills/skillTypes";
import { bundleOf, skill } from "./__fixtures__/bundleFixtures";
import { SkillBundleCard } from "./SkillBundleCard";
import { useBundleExpandStore } from "./useSkillBundles";

vi.mock("../abilities/power-pack/PowerPackEditDialog", () => ({ PowerPackEditDialog: () => null }));
vi.mock("./useSkillPresentations", () => ({ useSkillPresentations: () => new Map() }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}:${JSON.stringify(opts)}` : key,
  }),
}));

const BUNDLE = bundleOf("b-kit", "office-kit", "directory", ["docx", "xlsx"]);
const SWITCH_NAME = 'cli.card.toggle:{"name":"office-kit"}';

function renderCard(members: SkillInfo[], busy = false) {
  const onSetEnabled = vi.fn();
  const outerClick = vi.fn();
  const outerKeyDown = vi.fn();
  render(
    <div onClick={outerClick} onKeyDown={outerKeyDown}>
      <SkillBundleCard
        bundle={BUNDLE}
        members={members}
        busy={busy}
        renderMember={(member) => <div key={member.name}>{member.name}</div>}
        onSetEnabled={onSetEnabled}
        onUninstall={vi.fn()}
        onRename={vi.fn()}
        onRemoveMembers={vi.fn()}
        onDissolve={vi.fn()}
      />
    </div>,
  );
  return { onSetEnabled, outerClick, outerKeyDown };
}

const expanded = () => useBundleExpandStore.getState().expanded[BUNDLE.bundleId] === true;

describe("SkillBundleCard 底部开关 + ⋯", () => {
  beforeEach(() => {
    useBundleExpandStore.setState({ expanded: {} });
  });

  it("点开关、点 ⋯ 都不展开卡片，也不冒泡；点卡片本身仍原地展开", () => {
    const { onSetEnabled, outerClick } = renderCard([skill("docx"), skill("xlsx")]);
    const toggle = screen.getByRole("switch", { name: SWITCH_NAME });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle);
    expect(onSetEnabled).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByTestId("bundle-more-menu"));
    expect(screen.getAllByRole("menuitem").length).toBeGreaterThan(0);
    expect(expanded()).toBe(false);
    expect(screen.queryByTestId("bundle-expanded-row")).toBeNull();
    expect(outerClick).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "office-kit" }));
    expect(screen.getByTestId("bundle-expanded-row")).toBeInTheDocument();
  });

  it("开关上按 Enter 不冒泡到卡片", () => {
    const { outerKeyDown } = renderCard([skill("docx"), skill("xlsx")]);
    fireEvent.keyDown(screen.getByRole("switch", { name: SWITCH_NAME }), { key: "Enter" });
    fireEvent.keyDown(screen.getByTestId("bundle-more-menu"), { key: "Enter" });
    expect(outerKeyDown).not.toHaveBeenCalled();
    expect(expanded()).toBe(false);
  });

  it("部分启用时开关为关，点一下整组启用", () => {
    const { onSetEnabled } = renderCard([skill("docx"), { ...skill("xlsx"), enabled: false }]);
    expect(screen.getByTestId("bundle-partial-badge")).toBeInTheDocument();
    const toggle = screen.getByRole("switch", { name: SWITCH_NAME });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);
    expect(onSetEnabled).toHaveBeenCalledWith(true);
  });

  it("「卸载合集」排在 ⋯ 最后并标红，原有菜单项保留；底部不再有卸载文字按钮", () => {
    renderCard([skill("docx"), skill("xlsx")]);
    expect(screen.queryByRole("button", { name: "bundle.uninstall" })).toBeNull();
    fireEvent.click(screen.getByTestId("bundle-more-menu"));
    const items = screen.getAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "bundle.menu.rename",
      "bundle.menu.removeMembers",
      "powerPack.fromBundle",
      "bundle.uninstall",
    ]);
    expect(items[items.length - 1]).toHaveClass("text-danger");
    expect(items[0]).not.toHaveClass("text-danger");
  });

  it("busy 时开关与 ⋯ 都禁用", () => {
    renderCard([skill("docx"), skill("xlsx")], true);
    expect(screen.getByRole("switch", { name: SWITCH_NAME })).toBeDisabled();
    expect(screen.getByTestId("bundle-more-menu")).toBeDisabled();
  });
});
