/**
 * 示例卡「查看」按钮：卡片声明了 view 才有；点它只开关浮层、不触发卡片动作；
 * 窄档只有图标，无障碍名用解析后的文案；打开态用 aria-expanded 标出。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import type { PluginStarterCard } from "../../../generated/commands";
import { resetStarterViewStore, useStarterViewStore } from "./card-view/starterViewStore";
import { PLUGIN_CARD_VIEW_KEY, PLUGIN_CARD_VIEW_TEST_ID } from "./pluginCardConstants";
import { starterCard } from "./pluginCardTestFixtures";
import { PluginExampleCard } from "./PluginExampleCard";

const ID = "plugin:com.example.demo:outline";
const SIZE = { width: 420, height: 520 };

function viewCard(label: string | null = null): PluginStarterCard {
  return starterCard({
    pluginId: "com.example.demo",
    cardId: "outline",
    view: { label, iconUrl: null, size: SIZE },
  } as Partial<PluginStarterCard>);
}

function renderCard(card: PluginStarterCard, narrow = false) {
  const onClick = vi.fn();
  render(
    <PluginExampleCard
      id={ID}
      card={card}
      narrow={narrow}
      onClick={onClick}
      onHide={vi.fn()}
      onHidePlugin={vi.fn()}
    />,
  );
  return { onClick };
}

const viewButton = () => screen.queryByTestId(PLUGIN_CARD_VIEW_TEST_ID);

beforeEach(() => {
  resetStarterViewStore();
});

describe("PluginCardViewButton", () => {
  it("卡片没声明 view：没有查看按钮", () => {
    renderCard(starterCard());
    expect(viewButton()).toBeNull();
  });

  it("没给 label 用宿主文案；按钮声明弹出对话框，初始未展开", () => {
    renderCard(viewCard());
    const button = viewButton();
    expect(button?.getAttribute("aria-label")).toBe(PLUGIN_CARD_VIEW_KEY);
    expect(button?.getAttribute("title")).toBe(PLUGIN_CARD_VIEW_KEY);
    expect(button?.getAttribute("aria-haspopup")).toBe("dialog");
    expect(button?.getAttribute("aria-expanded")).toBe("false");
  });

  it("点查看只开浮层，不触发卡片动作；再点一下关上", () => {
    const { onClick } = renderCard(viewCard("看看大纲"));
    const button = viewButton() as HTMLElement;

    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
    expect(useStarterViewStore.getState().active?.slotId).toBe(ID);
    expect(button.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(button);
    expect(useStarterViewStore.getState().active).toBeNull();
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(onClick).not.toHaveBeenCalled();
  });

  it("宽档显示插件给的文案", () => {
    renderCard(viewCard("看看大纲"));
    expect(viewButton()?.textContent).toBe("看看大纲");
  });

  it("窄档只显示图标，无障碍名与 title 仍是解析后的文案", () => {
    renderCard(viewCard("看看大纲"), true);
    const button = viewButton();
    expect(button?.textContent).toBe("");
    expect(button?.getAttribute("aria-label")).toBe("看看大纲");
    expect(button?.getAttribute("title")).toBe("看看大纲");
  });
});
