import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PowerPack } from "../../../platform/powerPack";
import { PACK_MEMBER_KIND, PACK_SOURCE_USER } from "../../chat/power-pack/constants";
import { PowerPackCard } from "./PowerPackCard";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const MENU_ORDER = ["edit", "pin", "duplicate", "export", "delete"];

function pack(pinned = false): PowerPack {
  return {
    packId: "p-weekly",
    name: "周报三件套",
    icon: null,
    description: "",
    version: 1,
    source: PACK_SOURCE_USER,
    sourceRef: null,
    isPrivate: false,
    pinned,
    createdAt: 0,
    updatedAt: 0,
    members: [{ kind: PACK_MEMBER_KIND.SKILL, target: "docx", title: "docx", installHint: null }],
  };
}

function renderCard(pinned = false) {
  const onAction = vi.fn();
  const onTogglePin = vi.fn();
  render(
    <PowerPackCard
      pack={pack(pinned)}
      highlighted={false}
      busy={false}
      onAction={onAction}
      onTogglePin={onTogglePin}
    />,
  );
  return { onAction, onTogglePin };
}

const openMenu = () => fireEvent.click(screen.getByTestId("power-pack-more-menu"));

describe("PowerPackCard", () => {
  it("点卡片触发编辑；回车也一样", () => {
    const { onAction } = renderCard();
    const card = screen.getByRole("button", { name: "周报三件套" });
    fireEvent.click(card);
    expect(onAction).toHaveBeenCalledWith("edit");
    fireEvent.keyDown(card, { key: "Enter" });
    expect(onAction).toHaveBeenCalledTimes(2);
  });

  it("底部只有 ⋯，没有「编辑」「置顶」文字按钮", () => {
    renderCard();
    expect(screen.queryByText("powerPack.card.edit")).toBeNull();
    expect(screen.queryByText("powerPack.card.pin")).toBeNull();
    expect(screen.getByTestId("power-pack-more-menu")).toBeInTheDocument();
  });

  it("点 ⋯ 或在 ⋯ 上按键不冒泡触发编辑", () => {
    const { onAction } = renderCard();
    openMenu();
    fireEvent.keyDown(screen.getByTestId("power-pack-more-menu"), { key: "Escape" });
    expect(onAction).not.toHaveBeenCalled();
  });

  it("菜单项依次为编辑 / 置顶 / 复制 / 导出 / 删除，只有删除标红", () => {
    renderCard();
    openMenu();
    const items = screen.getAllByRole("menuitem");
    expect(items.map((item) => item.getAttribute("data-menu-item-id"))).toEqual(MENU_ORDER);
    expect(items.map((item) => item.textContent)).toEqual([
      "powerPack.card.edit",
      "powerPack.card.pin",
      "powerPack.card.duplicate",
      "powerPack.card.export",
      "powerPack.card.delete",
    ]);
    const danger = items.filter((item) => item.className.includes("text-danger"));
    expect(danger.map((item) => item.getAttribute("data-menu-item-id"))).toEqual(["delete"]);
  });

  it("菜单项各自派发动作，选中不冒泡成「点卡片」", () => {
    const { onAction, onTogglePin } = renderCard();
    for (const id of ["duplicate", "export", "delete"] as const) {
      openMenu();
      fireEvent.click(screen.getByRole("menuitem", { name: `powerPack.card.${id}` }));
      expect(onAction).toHaveBeenLastCalledWith(id);
    }
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "powerPack.card.pin" }));
    expect(onTogglePin).toHaveBeenCalledTimes(1);
    expect(onAction).not.toHaveBeenCalledWith("edit");
  });

  it("已置顶：角标显示图钉，菜单项改为「取消置顶」", () => {
    renderCard(true);
    openMenu();
    expect(screen.getByRole("menuitem", { name: "powerPack.card.unpin" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "powerPack.card.pin" })).toBeNull();
    expect(document.querySelector("svg.lucide-pin[aria-hidden]")).not.toBeNull();
  });
});
