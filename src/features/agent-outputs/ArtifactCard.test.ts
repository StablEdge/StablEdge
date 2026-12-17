// @vitest-environment jsdom
import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ArtifactCard } from "./ArtifactCard";
import type { ArtifactCardLabels } from "./types";

// 本文件测开放插件的系统：宿主平台固定成非 Linux，在哪种系统上跑结果都一样（Linux 见 `artifactRows.host.test`）。
vi.mock("../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/hostPlatform")>()),
  isLinuxHost: () => false,
}));

const LABELS: ArtifactCardLabels = {
  openWorkspace: "在工作区打开",
  openFile: "打开文件",
  revealFolder: "显示文件",
  saveAs: "另存为",
  install: "安装",
  saveToProject: "存入项目",
  source: {
    generated: "已生成",
    found: "已找到",
    modified: "已修改",
    reference: "参考",
    subagent_report: "调研报告",
    default: "产物",
  },
};

describe("ArtifactCard", () => {
  it("renders metadata and exposes all file actions", () => {
    const openWorkspace = vi.fn();
    const open = vi.fn();
    const reveal = vi.fn();
    const saveAs = vi.fn();
    render(
      createElement(ArtifactCard, {
        item: {
          fileName: "report.pdf",
          storedPath: "C:/out/report.pdf",
          fileSize: 2048,
          title: "分析报告",
          description: "最终版本",
          source: "generated",
        },
        labels: LABELS,
        onOpenWorkspace: openWorkspace,
        onOpen: open,
        onReveal: reveal,
        onSaveAs: saveAs,
        onInstall: vi.fn(),
      }),
    );

    // 安装只对插件包有意义：普通产物即使传了回调也不该冒出安装按钮。
    expect(screen.queryByRole("button", { name: "安装" })).toBeNull();
    // 「存入项目」只给调研报告：没传回调就没有按钮。
    expect(screen.queryByRole("button", { name: "存入项目" })).toBeNull();
    expect(screen.getByText("分析报告")).toBeTruthy();
    expect(screen.getByText("已生成")).toBeTruthy();
    // 「打开文件」是用系统应用打开：用外链图标，不再用会被认成「打开文件夹」的文件夹图标。
    const openFile = screen.getByRole("button", { name: "打开文件" });
    expect(openFile.querySelector(".lucide-external-link")).not.toBeNull();
    expect(openFile.querySelector(".lucide-folder-open")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "打开文件" }));
    fireEvent.click(screen.getByRole("button", { name: "显示文件" }));
    fireEvent.click(screen.getByRole("button", { name: "另存为" }));
    expect(open).toHaveBeenCalledOnce();
    expect(reveal).toHaveBeenCalledOnce();
    expect(saveAs).toHaveBeenCalledOnce();
    expect(openWorkspace).not.toHaveBeenCalled();
  });

  it("supports keyboard activation", () => {
    const openWorkspace = vi.fn();
    render(
      createElement(ArtifactCard, {
        item: { fileName: "result.md", storedPath: "C:/out/result.md", fileSize: 0 },
        labels: LABELS,
        onOpenWorkspace: openWorkspace,
        onOpen: vi.fn(),
        onReveal: vi.fn(),
        onSaveAs: vi.fn(),
      }),
    );

    fireEvent.keyDown(screen.getByTitle("在工作区打开"), { key: "Enter" });
    expect(openWorkspace).toHaveBeenCalledOnce();
  });

  it("调研报告给出存入项目入口，点击不连带打开整卡", () => {
    const saveToProject = vi.fn();
    const openWorkspace = vi.fn();
    render(
      createElement(ArtifactCard, {
        item: {
          fileName: "toolu_01.md",
          storedPath: "C:/conv/t1/subagent-reports/toolu_01.md",
          fileSize: 10,
          source: "subagent_report",
        },
        labels: LABELS,
        onOpenWorkspace: openWorkspace,
        onOpen: vi.fn(),
        onReveal: vi.fn(),
        onSaveAs: vi.fn(),
        onSaveToProject: saveToProject,
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "存入项目" }));
    expect(saveToProject).toHaveBeenCalledOnce();
    expect(openWorkspace).not.toHaveBeenCalled();
  });

  it("插件包产物给出安装入口，点击不连带触发整卡的打开", () => {
    const install = vi.fn();
    const openWorkspace = vi.fn();
    render(
      createElement(ArtifactCard, {
        item: {
          fileName: "writer-studio.seplugin",
          storedPath: "C:/out/writer-studio.seplugin",
          fileSize: 13_312,
        },
        labels: LABELS,
        onOpenWorkspace: openWorkspace,
        onOpen: vi.fn(),
        onReveal: vi.fn(),
        onSaveAs: vi.fn(),
        onInstall: install,
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "安装" }));
    expect(install).toHaveBeenCalledOnce();
    expect(openWorkspace).not.toHaveBeenCalled();
  });
});
