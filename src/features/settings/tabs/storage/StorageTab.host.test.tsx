/**
 * 「数据与存储」按宿主系统：图形版在所有系统上都开放插件（Linux 也一样，用户 11-23 15:5x 更正），
 * 指向插件存储的那行两边都画（登记在 `settings/hostPages.ts`）。各小节换成占位，只查画不画。
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({ linux: false }));
vi.mock("../../../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/hostPlatform")>()),
  isLinuxHost: () => host.linux,
}));
vi.mock("../../../global-folder/GlobalFolderSettingsControl", () => ({
  GlobalFolderSettingsControl: () => <div>global-folder-stub</div>,
}));
vi.mock("./KnowledgeBaseSection", () => ({
  KnowledgeBaseSection: () => <div>kb-stub</div>,
}));
vi.mock("./StorageOverviewSection", () => ({
  StorageOverviewSection: ({ part }: { part?: string }) => <div>overview-{part}</div>,
}));
vi.mock("../../ui/SettingsPageLink", () => ({
  SettingsPageNote: ({ i18nKey, page }: { i18nKey: string; page: string }) => (
    <div>
      {i18nKey}→{page}
    </div>
  ),
}));

import { StorageCleanupPage, StorageLocationPage } from "./StorageTab";

/** 插件数据位置、插件存储配额 12-01 起收回「系统与插件 › 插件」（domode），这两页末尾各留一行指路。 */
const PLUGIN_NOTE = "storage.pluginMoved→system.plugins";

beforeEach(() => {
  host.linux = false;
});

describe("StorageTab · 按宿主系统", () => {
  it("非 Linux：位置页、空间与清理页末尾各留一行指向插件存储的链接", () => {
    const location = render(<StorageLocationPage />);
    expect(screen.getByText(PLUGIN_NOTE)).toBeInTheDocument();
    location.unmount();

    render(<StorageCleanupPage />);
    expect(screen.getByText(PLUGIN_NOTE)).toBeInTheDocument();
  });

  it("Linux：两页同样留这行，同页其它小节照常", () => {
    host.linux = true;
    const location = render(<StorageLocationPage />);
    expect(screen.getByText(PLUGIN_NOTE)).toBeInTheDocument();
    expect(screen.getByText("global-folder-stub")).toBeInTheDocument();
    expect(screen.getByText("kb-stub")).toBeInTheDocument();
    location.unmount();

    render(<StorageCleanupPage />);
    expect(screen.getByText(PLUGIN_NOTE)).toBeInTheDocument();
    expect(screen.getByText("overview-cleanup")).toBeInTheDocument();
  });
});
