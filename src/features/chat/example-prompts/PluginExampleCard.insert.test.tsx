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
// 放入的执行（经它引到 plugin-chip 与宿主命令）渲染用不到，给个空桩；判动作的守卫用真的。
vi.mock("./pluginCardInsert", () => ({ insertStarterChip: vi.fn() }));

import { useThemeStore } from "../../../stores/themeStore";
import {
  PLUGIN_CARD_INSERT_KEY,
  PLUGIN_CARD_INVOKE_KEY,
  PLUGIN_CARD_SEND_KEY,
  PLUGIN_STARTER_INSERT_ACTION,
} from "./pluginCardConstants";
import { starterCard } from "./pluginCardTestFixtures";
import { PluginExampleCard } from "./PluginExampleCard";

const ID = "plugin:com.example.notes:weekly";

const insertCard = (chip: string | null) =>
  starterCard({
    cardId: "weekly",
    label: "带上周报模板",
    action: PLUGIN_STARTER_INSERT_ACTION,
    declaredAction: PLUGIN_STARTER_INSERT_ACTION,
    chip,
  });

beforeEach(() => {
  fetchPluginIconDataUrl.mockReset();
  useThemeStore.setState({ mode: "light", systemPrefersDark: false });
});

describe("PluginExampleCard：insert 卡", () => {
  it("带「引入」标记，点了把卡交给 onClick", () => {
    const card = insertCard("weekly-report");
    const onClick = vi.fn();
    render(
      <PluginExampleCard
        id={ID}
        card={card}
        narrow={false}
        onClick={onClick}
        onHide={vi.fn()}
        onHidePlugin={vi.fn()}
      />,
    );

    expect(screen.getByText(PLUGIN_CARD_INSERT_KEY)).toBeTruthy();
    expect(screen.queryByText(PLUGIN_CARD_SEND_KEY)).toBeNull();
    expect(screen.queryByText(PLUGIN_CARD_INVOKE_KEY)).toBeNull();
    fireEvent.click(screen.getByText(card.label));
    expect(onClick).toHaveBeenCalledWith(card);
  });

  it("没带 chip 的 insert 卡按 fill 显示，不标「引入」", () => {
    render(
      <PluginExampleCard
        id={ID}
        card={insertCard(null)}
        narrow={false}
        onClick={vi.fn()}
        onHide={vi.fn()}
        onHidePlugin={vi.fn()}
      />,
    );
    expect(screen.queryByText(PLUGIN_CARD_INSERT_KEY)).toBeNull();
  });
});
