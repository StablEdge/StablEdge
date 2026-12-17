import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PLUGIN_LAUNCH_WINDOW_HINT_KEY, PluginInstallLocations } from "./PluginInstallLocations";
import { surfaceManifest } from "./PluginInstallLocations.testFixtures";
import { summarizeInstallLocations } from "./installLocationSummary";

describe("summarizeInstallLocations", () => {
  it("launch=window 的锚点 workspace 不列为侧栏面板，窗口标记为入口开窗", () => {
    const summary = summarizeInstallLocations({
      contributions: {
        workspaces: [
          { id: "float_ui", title: "Float" },
          { id: "main", title: "Notes" },
        ],
        windows: [{ id: "clock", title: "Clock", workspace: "float_ui", launch: "window" }],
      },
    });
    expect(summary.sidebar).toEqual(["Notes"]);
    expect(summary.launchesWindow).toBe(true);
    expect(summary.windows[0]?.launchesFromEntry).toBe(true);
  });

  it("没写 launch 时第一个单实例、非网页窗口是主窗口，锚点 workspace 不列为侧栏面板", () => {
    const summary = summarizeInstallLocations({
      contributions: {
        workspaces: [
          { id: "float_ui", title: "Float" },
          { id: "main", title: "Notes" },
        ],
        windows: [
          { id: "multi", title: "Multi", workspace: "float_ui", single_instance: false },
          { id: "clock", title: "Clock", workspace: "float_ui" },
          { id: "second", title: "Second", workspace: "float_ui" },
        ],
      },
    });
    expect(summary.sidebar).toEqual(["Notes"]);
    expect(summary.launchesWindow).toBe(true);
    expect(summary.windows.map((item) => [item.id, item.launchesFromEntry])).toEqual([
      ["multi", false],
      ["clock", true],
      ["second", false],
    ]);
  });

  it("launch=panel 的 workspace 保留侧栏面板，没有入口开窗", () => {
    const summary = summarizeInstallLocations({
      contributions: {
        workspaces: [{ id: "main", title: "Notes" }],
        windows: [
          { id: "clock", title: "Clock", workspace: "main" },
          { id: "mini", title: "Mini", workspace: "main", launch: "panel" },
        ],
      },
    });
    expect(summary.sidebar).toEqual(["Notes"]);
    expect(summary.launchesWindow).toBe(false);
  });
});

describe("PluginInstallLocations", () => {
  it("shows the launch-window note only when a window launches from the entry", () => {
    const launchManifest = {
      contributions: {
        workspaces: [{ id: "float_ui", title: "Float" }],
        windows: [{ id: "clock", title: "Clock", workspace: "float_ui", launch: "window" }],
      },
    };
    const { unmount } = render(<PluginInstallLocations manifest={launchManifest} />);
    expect(screen.getByText(PLUGIN_LAUNCH_WINDOW_HINT_KEY)).toBeInTheDocument();
    unmount();
    render(<PluginInstallLocations manifest={surfaceManifest()} />);
    expect(screen.queryByText(PLUGIN_LAUNCH_WINDOW_HINT_KEY)).not.toBeInTheDocument();
  });
});
