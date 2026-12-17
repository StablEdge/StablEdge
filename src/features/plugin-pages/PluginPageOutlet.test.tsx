import { act, render, renderHook, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SidebarTab } from "../../components/Layout/layoutPrefs";
import { PLUGIN_PAGE_FALLBACK_TAB, PLUGIN_PAGE_TAB } from "./constants";
import { EMPTY_PLUGIN_SURFACE_CATALOG, mapPluginSurfaceCatalog } from "./pluginSurfaceCatalog";
import { usePluginSurfaceCatalogStore } from "./pluginSurfaceCatalogStore";
import { PluginPageOutlet } from "./PluginPageOutlet";
import { FIXTURE_WORKSPACE_ID, pluginRecordFixture } from "./testFixtures";
import { usePluginSurfaceController } from "./usePluginSurfaceController";

const OWNER = "com.example.page";
const PAGE_KEY = `${OWNER}:home`;
const INSTANCE = "instance-page";

const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  close: vi.fn(async () => undefined),
  list: vi.fn(async (): Promise<unknown[]> => []),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));
vi.mock("../../stores/themeStore", () => ({
  selectIsDark: () => false,
  useThemeStore: (selector: (state: unknown) => unknown) => selector({}),
}));
vi.mock("../../platform/pluginWorkspace", () => ({
  listPluginRecords: mocks.list,
  openPluginWorkspace: mocks.open,
  closePluginWorkspace: mocks.close,
  fetchPluginI18nMessages: vi.fn(async () => ({})),
}));
vi.mock("../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listenPluginLifecycleEvent: vi.fn(async () => () => undefined),
}));
vi.mock("../../shared/hooks/useFocusedInterval", () => ({ useFocusedInterval: () => undefined }));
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

function catalogWithPage() {
  return mapPluginSurfaceCatalog([
    pluginRecordFixture({
      pluginId: OWNER,
      pages: [{ id: "home", title: "Home", workspace: FIXTURE_WORKSPACE_ID }],
    }),
  ]);
}

beforeEach(() => {
  mocks.open.mockReset();
  mocks.close.mockClear();
  mocks.open.mockImplementation(async () => ({
    plugin_id: OWNER,
    workspace_id: FIXTURE_WORKSPACE_ID,
    instance_id: INSTANCE,
    nonce: "nonce",
    placement: "replace_files",
    title: "Home",
    url: `http://127.0.0.1:17641/secure/plugin-ui/token-${INSTANCE}/index.html`,
    expires_at: 0,
  }));
  usePluginSurfaceCatalogStore.getState().applyCatalog(catalogWithPage());
  usePluginSurfaceCatalogStore.setState({ activePageKey: PAGE_KEY });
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

describe("PluginPageOutlet", () => {
  it("mounts the page surface with the workspace session and closes it on unmount", async () => {
    const view = render(<PluginPageOutlet activeTab={PLUGIN_PAGE_TAB} setActiveTab={vi.fn()} />);
    expect(mocks.open).toHaveBeenCalledWith({
      plugin_id: OWNER,
      workspace_id: FIXTURE_WORKSPACE_ID,
      placement: "replace_files",
    });
    await waitFor(() =>
      expect(
        view.container.querySelector(`iframe[data-plugin-surface-instance="${INSTANCE}"]`),
      ).not.toBeNull(),
    );
    expect(view.container.querySelector('[data-plugin-surface="page"]')).not.toBeNull();
    view.unmount();
    expect(mocks.close).toHaveBeenCalledWith(INSTANCE);
  });

  it("renders nothing outside the plugin tab", () => {
    const view = render(<PluginPageOutlet activeTab="chat" setActiveTab={vi.fn()} />);
    expect(view.container.innerHTML).toBe("");
    expect(mocks.open).not.toHaveBeenCalled();
  });
});

describe("usePluginSurfaceController", () => {
  it("falls back to the default page when the active plugin page disappears", async () => {
    mocks.list.mockResolvedValue([
      pluginRecordFixture({
        pluginId: OWNER,
        pages: [{ id: "home", title: "Home", workspace: FIXTURE_WORKSPACE_ID }],
      }),
    ]);
    const { result } = renderHook(() => {
      const [tab, setTab] = useState<SidebarTab>(PLUGIN_PAGE_TAB);
      usePluginSurfaceController(tab, setTab);
      return tab;
    });
    await waitFor(() => expect(mocks.list).toHaveBeenCalled());
    expect(result.current).toBe(PLUGIN_PAGE_TAB);
    act(() => {
      usePluginSurfaceCatalogStore
        .getState()
        .applyCatalog(
          mapPluginSurfaceCatalog([pluginRecordFixture({ pluginId: OWNER, status: "disabled" })]),
        );
    });
    expect(result.current).toBe(PLUGIN_PAGE_FALLBACK_TAB);
  });

  it("switches to the plugin tab when another surface requests a page", () => {
    const { result } = renderHook(() => {
      const [tab, setTab] = useState<SidebarTab>("chat");
      usePluginSurfaceController(tab, setTab);
      return tab;
    });
    act(() => usePluginSurfaceCatalogStore.getState().openPage(PAGE_KEY));
    expect(result.current).toBe(PLUGIN_PAGE_TAB);
  });
});
