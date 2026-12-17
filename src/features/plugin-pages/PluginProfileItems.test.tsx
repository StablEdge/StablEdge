import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_PLUGIN_SURFACE_CATALOG, mapPluginSurfaceCatalog } from "./pluginSurfaceCatalog";
import { usePluginSurfaceCatalogStore } from "./pluginSurfaceCatalogStore";
import { registerPluginWindowOpener } from "./pluginWindowOpener";
import { PluginProfileItems } from "./PluginProfileItems";
import { FIXTURE_WORKSPACE_ID, pluginRecordFixture } from "./testFixtures";

const mocks = vi.hoisted(() => ({
  openWorkspace: vi.fn(async () => "leaf"),
  openPluginWindow: vi.fn(async () => ({ window_handle: "h" })),
  requestChatPage: vi.fn(),
  setPref: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));
vi.mock("../knowledge-plugins/PluginIcon", () => ({
  PluginIcon: () => <span data-testid="plugin-icon" />,
}));
vi.mock("../../platform/pluginWorkspace", () => ({ listPluginRecords: vi.fn(async () => []) }));
vi.mock("../plugin-workspace/pluginWorkspaceStore", () => ({
  usePluginWorkspaceStore: { getState: () => ({ open: mocks.openWorkspace }) },
}));
vi.mock("../../platform/pluginWindows", () => ({ openPluginWindow: mocks.openPluginWindow }));
vi.mock("../plugin-workspace/agentBindings", () => ({ sendThreadKey: () => "thread-key" }));
vi.mock("../../stores/chatPageRequestStore", () => ({ requestChatPage: mocks.requestChatPage }));
vi.mock("../../stores/uiPreferencesStore", () => ({
  useUiPreferences: { getState: () => ({ values: {}, set: mocks.setPref }) },
}));

const OWNER = "com.example.profile";

function loadCatalog() {
  usePluginSurfaceCatalogStore.getState().applyCatalog(
    mapPluginSurfaceCatalog([
      pluginRecordFixture({
        pluginId: OWNER,
        pages: [{ id: "home", title: "Home", workspace: FIXTURE_WORKSPACE_ID }],
        windows: [{ id: "float" }],
        profileItems: [
          {
            id: "sync",
            label: "Sync",
            menu: [
              {
                id: "panel",
                label: "Open panel",
                opens: { kind: "workspace", id: FIXTURE_WORKSPACE_ID },
              },
              { id: "page", label: "Open page", opens: { kind: "page", id: "home" } },
              { id: "win", label: "Open window", opens: { kind: "window", id: "float" } },
            ],
          },
        ],
      }),
    ]),
  );
}

beforeEach(() => {
  loadCatalog();
  mocks.openWorkspace.mockClear();
  mocks.requestChatPage.mockClear();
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

describe("PluginProfileItems", () => {
  it("renders icon, label and status as plain text", () => {
    usePluginSurfaceCatalogStore.getState().setStatus(`${OWNER}:sync`, "<b>bold</b><img src=x>");
    const { container } = render(<PluginProfileItems onItemSelect={vi.fn()} />);
    expect(screen.getByTestId("plugin-icon")).toBeInTheDocument();
    expect(screen.getByText("Sync")).toBeInTheDocument();
    const status = container.querySelector("[data-plugin-profile-status]") as HTMLElement;
    expect(status.textContent).toBe("<b>bold</b><img src=x>");
    expect(status.querySelector("b")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
  });

  it("routes workspace and page menu items and closes the menu", async () => {
    const onItemSelect = vi.fn();
    render(<PluginProfileItems onItemSelect={onItemSelect} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: "Open panel" }));
    });
    expect(mocks.requestChatPage).toHaveBeenCalledWith(false);
    expect(mocks.openWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ pluginId: OWNER }),
      undefined,
      "thread-key",
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Open page" }));
    const state = usePluginSurfaceCatalogStore.getState();
    expect(state.activePageKey).toBe(`${OWNER}:home`);
    expect(state.pageRequestSeq).toBe(1);
    expect(onItemSelect).toHaveBeenCalledTimes(2);
  });

  it("never shows window menu items, even when a window opener is registered", () => {
    const opener = vi.fn(async () => {});
    const dispose = registerPluginWindowOpener(opener);
    render(<PluginProfileItems onItemSelect={vi.fn()} />);
    expect(screen.queryByRole("menuitem", { name: "Open window" })).toBeNull();
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Open panel",
      "Open page",
    ]);
    expect(opener).not.toHaveBeenCalled();
    dispose();
  });

  it("有主窗口的 workspace 菜单项被过滤；仅剩它且无状态时整项不显示", () => {
    usePluginSurfaceCatalogStore.getState().applyCatalog(
      mapPluginSurfaceCatalog([
        pluginRecordFixture({
          pluginId: OWNER,
          windows: [{ id: "float", workspace: FIXTURE_WORKSPACE_ID, launch: "window" }],
          profileItems: [
            {
              id: "sync",
              label: "Sync",
              menu: [
                {
                  id: "panel",
                  label: "Open panel",
                  opens: { kind: "workspace", id: FIXTURE_WORKSPACE_ID },
                },
              ],
            },
          ],
        }),
      ]),
    );
    mocks.openPluginWindow.mockClear();
    const { container } = render(<PluginProfileItems onItemSelect={vi.fn()} />);
    expect(screen.queryByRole("menuitem", { name: "Open panel" })).toBeNull();
    expect(container.querySelector("[data-plugin-profile-items]")).toBeNull();
    expect(mocks.openPluginWindow).not.toHaveBeenCalled();
  });

  it("keeps page items and shows status-only items once status arrives", () => {
    usePluginSurfaceCatalogStore.getState().applyCatalog(
      mapPluginSurfaceCatalog([
        pluginRecordFixture({
          pluginId: OWNER,
          pages: [{ id: "home", title: "Home", workspace: FIXTURE_WORKSPACE_ID }],
          windows: [{ id: "float", workspace: FIXTURE_WORKSPACE_ID, launch: "window" }],
          profileItems: [
            {
              id: "sync",
              label: "Sync",
              menu: [
                { id: "win", label: "Open window", opens: { kind: "window", id: "float" } },
                { id: "page", label: "Open page", opens: { kind: "page", id: "home" } },
              ],
            },
            { id: "quota", label: "Quota", menu: [] },
          ],
        }),
      ]),
    );
    const { container } = render(<PluginProfileItems onItemSelect={vi.fn()} />);
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Open page"]);
    expect(container.querySelector(`[data-plugin-profile-item="${OWNER}:quota"]`)).toBeNull();
    act(() => {
      usePluginSurfaceCatalogStore.getState().setStatus(`${OWNER}:quota`, "80%");
    });
    expect(container.querySelector(`[data-plugin-profile-item="${OWNER}:quota"]`)).not.toBeNull();
    expect(screen.getByText("80%")).toBeInTheDocument();
  });

  it("disappears as soon as the plugin is disabled", () => {
    const { container } = render(<PluginProfileItems onItemSelect={vi.fn()} />);
    expect(container.querySelector("[data-plugin-profile-items]")).not.toBeNull();
    act(() => {
      usePluginSurfaceCatalogStore
        .getState()
        .applyCatalog(
          mapPluginSurfaceCatalog([pluginRecordFixture({ pluginId: OWNER, status: "disabled" })]),
        );
    });
    expect(container.querySelector("[data-plugin-profile-items]")).toBeNull();
    expect(usePluginSurfaceCatalogStore.getState().statuses).toEqual({});
  });
});
