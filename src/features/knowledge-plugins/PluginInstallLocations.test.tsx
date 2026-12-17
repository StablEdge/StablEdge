import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PluginInstallLocations } from "./PluginInstallLocations";
import { surfaceManifest } from "./PluginInstallLocations.testFixtures";
import { hasInstallLocations, summarizeInstallLocations } from "./installLocationSummary";

const ACCOUNT_PERMISSIONS = ["account.balance", "account.usage.models", "account.usage"];

const RISK = {
  ALWAYS_ON_TOP: "plugins.install.locations.risk.alwaysOnTop",
  POSITION: "plugins.install.locations.risk.position",
  HIDE_TASKBAR: "plugins.install.locations.risk.hideTaskbar",
  FRAMELESS_TRANSPARENT: "plugins.install.locations.risk.framelessTransparent",
  WEB: "plugins.install.locations.risk.web",
  WEB_ANY: "plugins.install.locations.risk.webAny",
  NET_LOCAL: "plugins.install.locations.risk.netLocal",
  AGENT_LITE: "plugins.install.locations.risk.agentLite",
} as const;

const ROW = {
  WINDOW: "plugins.install.locations.window",
  WEB_WINDOW: "plugins.install.locations.webWindow",
} as const;

function locationsRegion(): HTMLElement {
  return screen.getByRole("region", { name: "plugins.install.locations.title" });
}

/** 风险说明挂在哪一行下面：返回那一行的键（`<dt>`）文字；放在区块末尾时为 `undefined`。 */
function rowLabelOf(risk: HTMLElement): string | null | undefined {
  return risk.closest("dd")?.previousElementSibling?.textContent;
}

function permissionsManifest(permissions: string[]): Record<string, unknown> {
  return {
    requested_permissions: permissions.map((permission) => ({ permission, worker: "host" })),
  };
}

function webManifest(): Record<string, unknown> {
  return {
    contributions: {
      workspaces: [{ id: "main", title: "Notes" }],
      windows: [
        {
          id: "docs",
          title: "Docs",
          workspace: "main",
          chrome: "system",
          content: {
            kind: "web_allowlist",
            url: "https://docs.example.co.uk:8443/start?token=x",
            allowed_origins: [
              "https://docs.example.co.uk:8443",
              "https://login.example.co.uk",
              "https://a.cdn.net",
            ],
          },
        },
      ],
    },
    requested_permissions: [
      { permission: "ui.window", worker: "host", optional: false },
      { permission: "ui.window.web", worker: "host", optional: false },
    ],
  };
}

describe("summarizeInstallLocations", () => {
  it("groups every declared surface and narrows unknown fields", () => {
    const summary = summarizeInstallLocations(surfaceManifest());
    expect(summary.sidebar).toEqual(["Notes"]);
    expect(summary.topbar).toEqual(["Sync"]);
    expect(summary.pages).toEqual(["Board"]);
    expect(summary.profileItems).toEqual(["Online"]);
    expect(summary.windows).toEqual([
      {
        id: "mini",
        title: "Mini",
        chrome: "none",
        transparent: true,
        web: null,
        launchesFromEntry: false,
      },
      {
        id: "full",
        title: "full",
        chrome: "app",
        transparent: false,
        web: null,
        launchesFromEntry: false,
      },
    ]);
    expect(summary.editors).toEqual([{ id: "md", title: "Markdown", extensions: ["md"] }]);
    expect(summary.sensitivePermissions).toEqual(["ui.window.always_on_top", "ui.window.position"]);
    expect(summary.framelessTransparent).toBe(true);
  });

  it("tolerates manifests without contributions", () => {
    for (const value of [null, undefined, "x", {}, { contributions: [] }]) {
      const summary = summarizeInstallLocations(value);
      expect(hasInstallLocations(summary)).toBe(false);
      expect(summary.sensitivePermissions).toEqual([]);
    }
  });

  it("flags net.local as a sensitive network permission", () => {
    const summary = summarizeInstallLocations({
      requested_permissions: [
        { permission: "net.fetch", worker: "host", optional: false },
        { permission: "net.local", worker: "host", optional: true },
      ],
    });
    expect(summary.sensitivePermissions).toEqual(["net.local"]);
    expect(hasInstallLocations(summary)).toBe(false);
  });

  it("flags agent.lite as a sensitive Agent permission but not the account permissions", () => {
    const summary = summarizeInstallLocations(
      permissionsManifest([...ACCOUNT_PERMISSIONS, "agent.lite"]),
    );
    expect(summary.sensitivePermissions).toEqual(["agent.lite"]);
    expect(hasInstallLocations(summary)).toBe(false);
  });

  it("summarizes web windows by start host and registrable domains", () => {
    const summary = summarizeInstallLocations(webManifest());
    expect(summary.windows).toEqual([
      {
        id: "docs",
        title: "Docs",
        chrome: "system",
        transparent: false,
        web: {
          kind: "web_allowlist",
          host: "docs.example.co.uk:8443",
          registrableDomain: "example.co.uk",
          allowedDomains: ["example.co.uk", "cdn.net"],
        },
        launchesFromEntry: false,
      },
    ]);
    expect(summary.sensitivePermissions).toEqual(["ui.window.web"]);
  });

  it("ignores unknown content kinds", () => {
    const summary = summarizeInstallLocations({
      contributions: { windows: [{ id: "x", workspace: "main", content: { kind: "file" } }] },
    });
    expect(summary.windows[0]?.web).toBeNull();
  });

  it("falls back to legacy top-level workspaces", () => {
    const summary = summarizeInstallLocations({ workspaces: [{ id: "legacy" }] });
    expect(summary.sidebar).toEqual(["legacy"]);
  });
});

describe("PluginInstallLocations", () => {
  it("renders location groups and the risks for sensitive window abilities", () => {
    render(<PluginInstallLocations manifest={surfaceManifest()} />);
    const region = locationsRegion();
    expect(region).toBeVisible();
    expect(screen.getByText("plugins.install.locations.editorNextVersion")).toBeInTheDocument();
    // 单独使用时没有权限列表：权限类风险放在区块末尾，无边框透明挂在「窗口」行下面。
    expect(within(region).getByText(RISK.ALWAYS_ON_TOP).closest("dd")).toBeNull();
    expect(within(region).getByText(RISK.POSITION).closest("dd")).toBeNull();
    expect(rowLabelOf(screen.getByText(RISK.FRAMELESS_TRANSPARENT))).toBe(ROW.WINDOW);
    expect(screen.queryByText(RISK.HIDE_TASKBAR)).not.toBeInTheDocument();
  });

  it("skips the risks of permissions already listed and keeps the frameless one", () => {
    const listed = new Set(["ui.window.always_on_top", "ui.window.position"]);
    render(<PluginInstallLocations manifest={surfaceManifest()} listedPermissions={listed} />);
    expect(screen.queryByText(RISK.ALWAYS_ON_TOP)).not.toBeInTheDocument();
    expect(screen.queryByText(RISK.POSITION)).not.toBeInTheDocument();
    expect(rowLabelOf(screen.getByText(RISK.FRAMELESS_TRANSPARENT))).toBe(ROW.WINDOW);
  });

  it("lists web windows separately with the anchor note and web risk", () => {
    render(<PluginInstallLocations manifest={webManifest()} />);
    expect(screen.getByText("plugins.install.locations.webWindowItem")).toBeInTheDocument();
    expect(screen.getByText("plugins.install.locations.webWindowAnchor")).toBeInTheDocument();
    expect(screen.queryByText("plugins.install.locations.windowItem")).not.toBeInTheDocument();
    expect(rowLabelOf(screen.getByText(RISK.WEB))).toBe(ROW.WEB_WINDOW);
  });

  it("puts the web risk at the end when there is no web window row", () => {
    render(<PluginInstallLocations manifest={permissionsManifest(["ui.window.web"])} />);
    expect(within(locationsRegion()).getByText(RISK.WEB).closest("dd")).toBeNull();
  });

  it("puts the frameless risk at the end when only a web window is declared", () => {
    const manifest = webManifest();
    const contributions = manifest.contributions as { windows: Record<string, unknown>[] };
    contributions.windows = contributions.windows.map((window) => ({
      ...window,
      chrome: "none",
      transparent: true,
    }));
    render(<PluginInstallLocations manifest={manifest} />);
    expect(screen.queryByText(ROW.WINDOW)).not.toBeInTheDocument();
    expect(
      within(locationsRegion()).getByText(RISK.FRAMELESS_TRANSPARENT).closest("dd"),
    ).toBeNull();
  });

  it("labels web_any windows and warns with the web_any risk", () => {
    render(
      <PluginInstallLocations
        manifest={{
          contributions: {
            windows: [
              {
                id: "browse",
                title: "Browse",
                workspace: "main",
                chrome: "system",
                content: { kind: "web_any", url: "https://news.example.org/" },
              },
            ],
          },
          requested_permissions: [{ permission: "ui.window.web_any", worker: "host" }],
        }}
      />,
    );
    expect(screen.getByText("plugins.install.locations.webAnyWindowItem")).toBeInTheDocument();
    expect(rowLabelOf(screen.getByText(RISK.WEB_ANY))).toBe(ROW.WEB_WINDOW);
  });

  it("warns about net.local even without any surface location", () => {
    render(
      <PluginInstallLocations
        manifest={{ requested_permissions: [{ permission: "net.local", worker: "main" }] }}
      />,
    );
    expect(within(locationsRegion()).getByText(RISK.NET_LOCAL)).toBeVisible();
  });

  it("warns about agent.lite even without any surface location", () => {
    render(<PluginInstallLocations manifest={permissionsManifest(["agent.lite"])} />);
    expect(within(locationsRegion()).getByText(RISK.AGENT_LITE)).toBeVisible();
  });

  it("shows no risk when only the read-only account permissions are requested", () => {
    const { container } = render(
      <PluginInstallLocations manifest={permissionsManifest(ACCOUNT_PERMISSIONS)} />,
    );
    expect(screen.queryByText(/plugins\.install\.locations\.risk\./)).not.toBeInTheDocument();
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing when the plugin declares no locations", () => {
    const { container } = render(<PluginInstallLocations manifest={{ contributions: {} }} />);
    expect(container).toBeEmptyDOMElement();
  });
});
