import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PluginInstallLocations } from "./PluginInstallLocations";
import { hasInstallLocations, summarizeInstallLocations } from "./installLocationSummary";
import { STARTER_CARDS_LABEL_KEY } from "./starterCardsLine";

const starterManifest = {
  contributions: {
    starter_cards: [
      { id: "digest", label: "把今天的速记整理成日报" },
      { id: "resume", label: "接着写上次的笔记", action: "invoke" },
    ],
  },
};

describe("安装页「新对话页」一行", () => {
  it("只声明了示例卡也算有出现位置", () => {
    const summary = summarizeInstallLocations(starterManifest);
    expect(summary.starterCards).toEqual({ count: 2, dynamic: false });
    expect(hasInstallLocations(summary)).toBe(true);
    expect(hasInstallLocations(summarizeInstallLocations({ contributions: {} }))).toBe(false);
  });

  it("列出「会在新对话页显示示例卡」，没声明就不列", () => {
    const { unmount } = render(<PluginInstallLocations manifest={starterManifest} />);
    expect(screen.getByText(STARTER_CARDS_LABEL_KEY)).toBeInTheDocument();
    expect(screen.getByText("plugins.starterCards.fixed")).toBeInTheDocument();
    unmount();

    render(
      <PluginInstallLocations
        manifest={{ contributions: { topbar_items: [{ id: "s", label: "Sync" }] } }}
      />,
    );
    expect(screen.queryByText(STARTER_CARDS_LABEL_KEY)).not.toBeInTheDocument();
  });
});
