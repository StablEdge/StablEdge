import { describe, expect, it } from "vitest";
import {
  mapPluginSurfaceCatalog,
  parseHiddenPluginNavKeys,
  serializeHiddenPluginNavKeys,
} from "./pluginSurfaceCatalog";
import { FIXTURE_WORKSPACE_ID, pluginRecordFixture } from "./testFixtures";

const PAGE = { id: "home", title: "Home", workspace: FIXTURE_WORKSPACE_ID };

describe("mapPluginSurfaceCatalog", () => {
  it("maps enabled plugin pages with their granted workspace", () => {
    const catalog = mapPluginSurfaceCatalog([
      pluginRecordFixture({ pluginId: "a.b", pages: [PAGE] }),
    ]);
    expect(catalog.pages).toHaveLength(1);
    expect(catalog.pages[0]).toMatchObject({ key: "a.b:home", pluginId: "a.b" });
    expect(catalog.pages[0].workspace.workspace.id).toBe(FIXTURE_WORKSPACE_ID);
  });

  it("drops disabled plugins and pages whose workspace lost ui.workspace", () => {
    const catalog = mapPluginSurfaceCatalog([
      pluginRecordFixture({ pluginId: "off", status: "disabled", pages: [PAGE] }),
      pluginRecordFixture({ pluginId: "revoked", workspaceGranted: false, pages: [PAGE] }),
    ]);
    expect(catalog.pages).toEqual([]);
  });

  it("keeps at most one page per plugin and two profile items", () => {
    const item = (id: string) => ({ id, label: id, menu: [] });
    const catalog = mapPluginSurfaceCatalog([
      pluginRecordFixture({
        pluginId: "many",
        pages: [PAGE, { ...PAGE, id: "second" }],
        profileItems: [item("one"), item("two"), item("three")],
      }),
    ]);
    expect(catalog.pages.map((entry) => entry.page.id)).toEqual(["home"]);
    expect(catalog.profileItems.map((entry) => entry.item.id)).toEqual(["one", "two"]);
  });

  it("resolves menu targets only inside the same plugin", () => {
    const catalog = mapPluginSurfaceCatalog([
      pluginRecordFixture({
        pluginId: "owner",
        pages: [PAGE],
        windows: [{ id: "float" }],
        profileItems: [
          {
            id: "status",
            label: "Status",
            menu: [
              {
                id: "panel",
                label: "Panel",
                opens: { kind: "workspace", id: FIXTURE_WORKSPACE_ID },
              },
              { id: "page", label: "Page", opens: { kind: "page", id: "home" } },
              { id: "win", label: "Win", opens: { kind: "window", id: "float" } },
              { id: "ghost", label: "Ghost", opens: { kind: "page", id: "missing" } },
              { id: "bad", label: "Bad", opens: { kind: "editor", id: "x" } },
            ],
          },
        ],
      }),
      pluginRecordFixture({ pluginId: "other", pages: [{ ...PAGE, id: "theirs" }] }),
    ]);
    const menu = catalog.profileItems[0].menu;
    // 开窗菜单项（opens.kind = window）不再进入信息条（用户 11-14）。
    expect(menu.map((entry) => entry.kind)).toEqual(["workspace", "page"]);
    expect(menu[1]).toMatchObject({ kind: "page", pageKey: "owner:home" });
  });

  it("drops workspace menu items that would open a main window", () => {
    const catalog = mapPluginSurfaceCatalog([
      pluginRecordFixture({
        pluginId: "float",
        pages: [PAGE],
        windows: [{ id: "clock", workspace: FIXTURE_WORKSPACE_ID }],
        profileItems: [
          {
            id: "status",
            label: "Status",
            menu: [
              {
                id: "panel",
                label: "Panel",
                opens: { kind: "workspace", id: FIXTURE_WORKSPACE_ID },
              },
              { id: "page", label: "Page", opens: { kind: "page", id: "home" } },
            ],
          },
        ],
      }),
    ]);
    expect(catalog.profileItems.map((entry) => entry.item.id)).toEqual(["status"]);
    expect(catalog.profileItems[0].menu.map((entry) => entry.kind)).toEqual(["page"]);
  });

  it("keeps workspace menu items when the window is declared launch=panel", () => {
    const catalog = mapPluginSurfaceCatalog([
      pluginRecordFixture({
        pluginId: "panel",
        windows: [{ id: "clock", workspace: FIXTURE_WORKSPACE_ID, launch: "panel" }],
        profileItems: [
          {
            id: "status",
            label: "Status",
            menu: [
              {
                id: "panel",
                label: "Panel",
                opens: { kind: "workspace", id: FIXTURE_WORKSPACE_ID },
              },
            ],
          },
        ],
      }),
    ]);
    expect(catalog.profileItems[0].menu.map((entry) => entry.kind)).toEqual(["workspace"]);
  });
});

describe("hidden plugin nav keys", () => {
  it("round-trips and ignores malformed values", () => {
    expect([...parseHiddenPluginNavKeys(serializeHiddenPluginNavKeys(["b", "a", "a"]))]).toEqual([
      "a",
      "b",
    ]);
    expect(parseHiddenPluginNavKeys("not json").size).toBe(0);
    expect(parseHiddenPluginNavKeys('{"a":1}').size).toBe(0);
    expect([...parseHiddenPluginNavKeys('["x",1]')]).toEqual(["x"]);
    expect(parseHiddenPluginNavKeys(undefined).size).toBe(0);
  });
});
