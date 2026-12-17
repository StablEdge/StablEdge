import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { PLUGIN_PAGE_TAB, PREF_KEY_PLUGIN_NAV_HIDDEN } from "./constants";
import { PluginNavEntries, PluginNavFloatingEntries } from "./PluginNavEntries";
import { PluginNavVisibilitySettings } from "./PluginNavVisibilitySettings";
import { EMPTY_PLUGIN_SURFACE_CATALOG, mapPluginSurfaceCatalog } from "./pluginSurfaceCatalog";
import { usePluginSurfaceCatalogStore } from "./pluginSurfaceCatalogStore";
import { FIXTURE_WORKSPACE_ID, pluginRecordFixture } from "./testFixtures";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, vars?: Record<string, string>) =>
      vars ? `${key}:${Object.values(vars).join("|")}` : key,
    i18n: { language: "zh-CN" },
  }),
}));
vi.mock("../knowledge-plugins/PluginIcon", () => ({
  PluginIcon: () => <span data-testid="plugin-icon" />,
}));
vi.mock("../../platform/pluginWorkspace", () => ({ listPluginRecords: vi.fn(async () => []) }));
vi.mock("./usePluginSurfaceController", () => ({ usePluginSurfaceController: () => undefined }));
vi.mock("../../stores/uiPreferencesStore", async () => {
  const { create } = await import("zustand");
  interface PrefState {
    values: Record<string, string>;
    set: (key: string, value: string) => void;
  }
  const useUiPreferences = create<PrefState>((set) => ({
    values: {},
    set: (key, value) => set((state) => ({ values: { ...state.values, [key]: value } })),
  }));
  return { useUiPreferences };
});

const ALPHA = "com.example.alpha";
const BETA = "com.example.beta";

function page(pluginId: string) {
  return pluginRecordFixture({
    pluginId,
    pages: [{ id: "home", title: `${pluginId}-page`, workspace: FIXTURE_WORKSPACE_ID }],
  });
}

function entryKeys(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll("[data-plugin-nav-entry]")).map(
    (node) => node.getAttribute("data-plugin-nav-entry") ?? "",
  );
}

beforeEach(() => {
  useUiPreferences.setState({ values: {} });
  usePluginSurfaceCatalogStore
    .getState()
    .applyCatalog(mapPluginSurfaceCatalog([page(BETA), page(ALPHA)]));
});

afterEach(() => {
  usePluginSurfaceCatalogStore.setState({
    catalog: EMPTY_PLUGIN_SURFACE_CATALOG,
    statuses: {},
    loaded: false,
    activePageKey: null,
    pageRequestSeq: 0,
  });
});

describe("PluginNavEntries", () => {
  it("renders one entry per plugin page, sorted, with the plugin name in the hint", () => {
    const { container } = render(
      <PluginNavEntries activeTab="chat" setActiveTab={vi.fn()} expanded />,
    );
    expect(entryKeys(container)).toEqual([`${ALPHA}:home`, `${BETA}:home`]);
    const first = container.querySelector("[data-plugin-nav-entry]") as HTMLElement;
    expect(first.getAttribute("title")).toContain(`${ALPHA}-name`);
    expect(first.textContent).toBe(`${ALPHA}-page`);
  });

  it("hides entries the user turned off in settings without touching others", () => {
    useUiPreferences.setState({
      values: { [PREF_KEY_PLUGIN_NAV_HIDDEN]: JSON.stringify([`${ALPHA}:home`]) },
    });
    const { container } = render(
      <PluginNavEntries activeTab="chat" setActiveTab={vi.fn()} expanded={false} />,
    );
    expect(entryKeys(container)).toEqual([`${BETA}:home`]);
  });

  it("opens the plugin page and switches to the plugin tab on click", () => {
    const setActiveTab = vi.fn();
    const { container } = render(
      <PluginNavFloatingEntries
        activeTab="chat"
        setActiveTab={setActiveTab}
        expanded
        floating={{ rowClassName: "row", highlightClassName: (active) => (active ? "on" : "off") }}
      />,
    );
    fireEvent.click(container.querySelector(`[data-plugin-nav-entry="${BETA}:home"]`) as Element);
    expect(setActiveTab).toHaveBeenCalledWith(PLUGIN_PAGE_TAB);
    expect(usePluginSurfaceCatalogStore.getState().activePageKey).toBe(`${BETA}:home`);
  });

  it("renders nothing once the owning plugin is disabled", () => {
    const { container } = render(
      <PluginNavEntries activeTab="chat" setActiveTab={vi.fn()} expanded />,
    );
    act(() => {
      usePluginSurfaceCatalogStore
        .getState()
        .applyCatalog(
          mapPluginSurfaceCatalog([pluginRecordFixture({ pluginId: ALPHA, status: "disabled" })]),
        );
    });
    expect(entryKeys(container)).toEqual([]);
  });
});

describe("PluginNavVisibilitySettings", () => {
  it("writes the hidden list when a toggle is switched off and back on", () => {
    const { getAllByRole } = render(<PluginNavVisibilitySettings />);
    const toggles = getAllByRole("switch");
    expect(toggles).toHaveLength(2);
    fireEvent.click(toggles[0]);
    const hidden = useUiPreferences.getState().values[PREF_KEY_PLUGIN_NAV_HIDDEN];
    expect(JSON.parse(hidden)).toHaveLength(1);
    fireEvent.click(getAllByRole("switch")[0]);
    expect(JSON.parse(useUiPreferences.getState().values[PREF_KEY_PLUGIN_NAV_HIDDEN])).toEqual([]);
  });

  it("renders nothing when no plugin declares a page", () => {
    usePluginSurfaceCatalogStore.getState().applyCatalog(EMPTY_PLUGIN_SURFACE_CATALOG);
    const { container } = render(<PluginNavVisibilitySettings />);
    expect(container.innerHTML).toBe("");
  });
});
