import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { fetchPluginIconDataUrl } = vi.hoisted(() => ({
  fetchPluginIconDataUrl: vi.fn<(pluginId: string) => Promise<string>>(),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../../platform/pluginWorkspace", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/pluginWorkspace")>()),
  fetchPluginIconDataUrl: (pluginId: string) => fetchPluginIconDataUrl(pluginId),
}));

import type { PluginStarterBackgroundView } from "../../../generated/commands";
import { useThemeStore } from "../../../stores/themeStore";
import { EXAMPLE_MENU_HIDE_KEY, EXAMPLE_MENU_LABEL_KEY } from "./constants";
import {
  PLUGIN_CARD_BG_LAYER_CLASS,
  PLUGIN_CARD_BG_SHELL_CLASS,
  PLUGIN_CARD_HIDE_PLUGIN_KEY,
  PLUGIN_CARD_INVOKE_KEY,
  PLUGIN_CARD_SEND_KEY,
} from "./pluginCardConstants";
import { starterCard } from "./pluginCardTestFixtures";
import { PluginExampleCard, type PluginExampleCardProps } from "./PluginExampleCard";

const ID = "plugin:com.example.notes:digest";
const LIGHT = "data:image/webp;base64,TElHSFQ=";
const DARK = "data:image/webp;base64,REFSSw==";

const background = (withDark: boolean): PluginStarterBackgroundView => ({
  light: { kind: "image", url: LIGHT },
  dark: withDark ? { kind: "image", url: DARK } : null,
  position: "top",
});

const renderCard = (over: Partial<PluginExampleCardProps> = {}) => {
  const props: PluginExampleCardProps = {
    id: ID,
    card: starterCard(),
    narrow: false,
    onClick: vi.fn(),
    onHide: vi.fn(),
    onHidePlugin: vi.fn(),
    ...over,
  };
  const view = render(<PluginExampleCard {...props} />);
  return { ...view, props };
};

const layer = (container: HTMLElement) =>
  container.querySelector<HTMLElement>(`.${PLUGIN_CARD_BG_LAYER_CLASS}`);

beforeEach(() => {
  fetchPluginIconDataUrl.mockReset();
  useThemeStore.setState({ mode: "light", systemPrefersDark: false });
});

describe("PluginExampleCard", () => {
  it("没有背景：标题、插件名、fill 不带动作标识，点了把卡交给 onClick", () => {
    const { container, props } = renderCard();

    expect(screen.getByText(props.card.label)).toBeTruthy();
    expect(screen.getByText(props.card.pluginName)).toBeTruthy();
    expect(screen.queryByText(PLUGIN_CARD_INVOKE_KEY)).toBeNull();
    expect(container.querySelector(`.${PLUGIN_CARD_BG_SHELL_CLASS}`)).toBeNull();

    fireEvent.click(screen.getByText(props.card.label));
    expect(props.onClick).toHaveBeenCalledWith(props.card);
  });

  it("invoke 卡标「打开插件」，send 卡标「直接发送」", () => {
    renderCard({ card: starterCard({ action: "invoke", declaredAction: "invoke" }) });
    expect(screen.getByText(PLUGIN_CARD_INVOKE_KEY)).toBeTruthy();

    renderCard({ card: starterCard({ action: "send", declaredAction: "send", canSend: true }) });
    expect(screen.getByText(PLUGIN_CARD_SEND_KEY)).toBeTruthy();
  });

  it("图标按卡上的 pluginHasIcon：有就取插件图标，没有不取", async () => {
    const ICON = "data:image/png;base64,SUNPTg==";
    fetchPluginIconDataUrl.mockResolvedValue(ICON);
    const { unmount } = renderCard({ card: starterCard({ pluginHasIcon: false }) });
    expect(fetchPluginIconDataUrl).not.toHaveBeenCalled();
    unmount();

    const card = starterCard({ pluginHasIcon: true });
    const view = renderCard({ card });
    await vi.waitFor(() => expect(view.container.querySelector("img")?.src).toBe(ICON));
    expect(fetchPluginIconDataUrl).toHaveBeenCalledWith(card.pluginId);
  });

  it("带背景：浅色用浅色图，位置按声明；深色有深色图就换图", () => {
    const card = starterCard({ background: background(true) });
    const { container, unmount } = renderCard({ card });

    expect(container.querySelector(`.${PLUGIN_CARD_BG_SHELL_CLASS}`)).toBeTruthy();
    expect(layer(container)?.style.backgroundImage).toContain(LIGHT);
    expect(layer(container)?.style.backgroundPosition).toBe("center top");
    unmount();

    useThemeStore.setState({ mode: "dark" });
    const dark = renderCard({ card });
    expect(layer(dark.container)?.style.backgroundImage).toContain(DARK);
    expect(layer(dark.container)?.hasAttribute("data-dimmed")).toBe(false);
  });

  it("深色下只有浅色图：沿用浅色图并压暗", () => {
    useThemeStore.setState({ mode: "dark" });
    const { container } = renderCard({ card: starterCard({ background: background(false) }) });

    expect(layer(container)?.style.backgroundImage).toContain(LIGHT);
    expect(layer(container)?.hasAttribute("data-dimmed")).toBe(true);
  });

  it("一列的窄档不画背景", () => {
    const { container } = renderCard({
      narrow: true,
      card: starterCard({ background: background(true) }),
    });

    expect(layer(container)).toBeNull();
  });

  it("「⋯」菜单：隐藏这张、不再显示这个插件的卡", async () => {
    const { props } = renderCard();
    const openMenu = () =>
      fireEvent.click(screen.getByRole("button", { name: EXAMPLE_MENU_LABEL_KEY }));

    openMenu();
    fireEvent.click(await screen.findByText(PLUGIN_CARD_HIDE_PLUGIN_KEY));
    expect(props.onHidePlugin).toHaveBeenCalledWith(ID, props.card.pluginId);

    openMenu();
    fireEvent.click(await screen.findByText(EXAMPLE_MENU_HIDE_KEY));
    expect(props.onHide).toHaveBeenCalledWith(ID);
  });
});
