/**
 * 产物卡方案 C 的单张大图卡和缩略图条小块：先 resolve 再读、文件不在原位置的降级、文本类预览面。
 * 缩略图 / 文本读取的边界（5 MB、并发、LRU）见 useArtifactThumb.test.ts。
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";

const invokeCmdMock = vi.hoisted(() => vi.fn());
const lightboxMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/invoke", () => ({ invokeCmd: invokeCmdMock }));
vi.mock("../../stores/remoteWorkspacePath", () => ({ isRemoteWorkspacePath: () => false }));
vi.mock("../../components/Chat/imageLightboxStore", () => ({ openImageLightbox: lightboxMock }));
// 本文件讲的是开放插件的系统（插件包卡出「安装」）；门禁也在 Linux 上跑，固定成非 Linux。
// 不开放插件时不出「安装」见 artifactRows / hostPlugins 的测试。
vi.mock("../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/hostPlatform")>()),
  isLinuxHost: () => false,
}));

import { resetArtifactPreviewStateForTests } from "./artifactPreviewCache";
import { ArtifactPreviewCard } from "./ArtifactPreviewCard";
import { ArtifactTile } from "./ArtifactTile";
import type { ArtifactItem } from "./types";

const THUMB = "data:image/png;base64,THUMB";

function item(fileName: string, extra: Partial<ArtifactItem> = {}): ArtifactItem {
  return {
    id: `out-${fileName}`,
    fileName,
    storedPath: `conv/${fileName}`,
    fileSize: 2048,
    createdAt: 1,
    threadId: "t1",
    source: "generated",
    ...extra,
  };
}

const callNames = () => invokeCmdMock.mock.calls.map(([name]) => name as string);
const callsOf = (cmd: string) => callNames().filter((name) => name === cmd);

function hostReturns(files: Record<string, string>) {
  invokeCmdMock.mockImplementation(async (cmd: string, args: { storedPath?: string }) => {
    if (cmd === CMD.AGENT_OUTPUT_RESOLVE) return `D:/abs/${args.storedPath}`;
    if (cmd === CMD.FS_READ_IMAGE_THUMBNAIL) return { thumbnail_data_url: THUMB };
    if (cmd === CMD.FS_READ_TEXT_HEAD) {
      const path = (args as { path?: string }).path ?? "";
      return { text: files[path] ?? "", truncated: false };
    }
    return undefined;
  });
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  resetArtifactPreviewStateForTests();
  lightboxMock.mockReset();
  invokeCmdMock.mockReset();
  // jsdom 里 setup 补的 IntersectionObserver 不会触发相交；拿掉它，组件就按「已在视口」处理。
  vi.stubGlobal("IntersectionObserver", undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ArtifactPreviewCard（单张大图卡）", () => {
  it("先 resolve 再读缩略图；「查看大图」用 resolve 后的路径进媒体查看器", async () => {
    hostReturns({});
    render(<ArtifactPreviewCard item={item("图表.png")} />);

    const img = await screen.findByRole("img", { name: "图表.png" });
    expect(img).toHaveAttribute("src", THUMB);
    expect(screen.getByTestId("artifact-preview-card")).toHaveAttribute(
      "data-thumb-status",
      "ready",
    );
    const names = callNames();
    expect(names.indexOf(CMD.AGENT_OUTPUT_RESOLVE)).toBeGreaterThanOrEqual(0);
    expect(names.indexOf(CMD.AGENT_OUTPUT_RESOLVE)).toBeLessThan(
      names.indexOf(CMD.FS_READ_IMAGE_THUMBNAIL),
    );
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.FS_READ_IMAGE_THUMBNAIL, {
      path: "D:/abs/conv/图表.png",
    });

    fireEvent.click(screen.getByRole("button", { name: "查看大图" }));
    expect(lightboxMock).toHaveBeenCalledWith({
      path: "D:/abs/conv/图表.png",
      name: "图表.png",
      threadId: "t1",
    });
    // 「打开文件」是带字按钮，用外链图标，不用文件夹图标。
    const openButton = screen.getByRole("button", { name: "用系统应用打开" });
    expect(openButton.querySelector(".lucide-external-link")).not.toBeNull();
    expect(screen.getByRole("button", { name: "更多操作" })).toHaveAttribute(
      "aria-haspopup",
      "menu",
    );
  });

  it("resolve 失败：显示「文件已不在原位置」，不读图，按钮全部不可用，菜单只剩复制路径和删除记录", async () => {
    const user = userEvent.setup();
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.AGENT_OUTPUT_RESOLVE) throw new Error("not in workspace");
      return undefined;
    });
    render(<ArtifactPreviewCard item={item("旧图.png")} />);

    expect(await screen.findByText("文件已不在原位置")).toBeInTheDocument();
    expect(screen.getByTestId("artifact-preview-card")).toHaveAttribute(
      "data-thumb-status",
      "missing",
    );
    expect(callsOf(CMD.FS_READ_IMAGE_THUMBNAIL)).toHaveLength(0);
    expect(callsOf(CMD.FS_READ_AS_DATA_URL)).toHaveLength(0);
    expect(screen.getByRole("button", { name: "查看大图: 旧图.png" })).toBeDisabled();
    for (const name of ["查看大图", "用系统应用打开", "在文件夹中显示", "另存为"]) {
      expect(screen.getByRole("button", { name })).toBeDisabled();
    }

    await user.click(screen.getByRole("button", { name: "更多操作" }));
    expect(await screen.findByRole("menuitem", { name: "复制路径" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "删除记录" })).toBeInTheDocument();
    expect(screen.getAllByRole("menuitem")).toHaveLength(2);
    expect(screen.queryAllByRole("menuitemcheckbox")).toHaveLength(0);
    expect(callsOf(CMD.FS_LIST_EXTERNAL_EDITORS)).toHaveLength(0);

    // 文件已经不在了：即便是生成的产物，确认文案也按「只移除记录」说。
    await user.click(screen.getByRole("menuitem", { name: "删除记录" }));
    expect(screen.getByText(/原文件保留在磁盘上/)).toBeInTheDocument();
    expect(screen.queryByText(/将删除文件/)).not.toBeInTheDocument();
  });
});

describe("ArtifactTile（缩略图条小块）", () => {
  it("md：resolve 后读文本，预览面是前几行，副信息写行数和大小", async () => {
    hostReturns({ "D:/abs/conv/笔记.md": "\n# 周报\n本周完成\n下周计划\n风险\n第五行\n" });
    render(<ArtifactTile item={item("笔记.md")} />);

    expect(await screen.findByText("# 周报")).toBeInTheDocument();
    for (const line of ["本周完成", "下周计划", "风险"]) {
      expect(screen.getByText(line)).toBeInTheDocument();
    }
    expect(screen.queryByText("第五行")).toBeNull();
    expect(screen.getByText("6 行 · 2.0 KB")).toBeInTheDocument();

    const names = callNames();
    expect(names.indexOf(CMD.AGENT_OUTPUT_RESOLVE)).toBeLessThan(
      names.indexOf(CMD.FS_READ_TEXT_HEAD),
    );
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.FS_READ_TEXT_HEAD, {
      path: "D:/abs/conv/笔记.md",
      maxBytes: 256 * 1024,
    });
    expect(callsOf(CMD.FS_READ_IMAGE_THUMBNAIL)).toHaveLength(0);

    const tile = screen.getByTestId("artifact-tile");
    expect(tile).toHaveAttribute("role", "button");
    expect(tile).toHaveAttribute("tabindex", "0");
    expect(tile).toHaveAccessibleName("打开: 笔记.md");
  });

  it("html：预览面显示 <title>，主操作是「预览」", async () => {
    hostReturns({
      "D:/abs/conv/page.html": "<html><head><title>销售 &amp; 库存</title></head></html>",
    });
    render(<ArtifactTile item={item("page.html")} />);

    expect(await screen.findByText("销售 & 库存")).toBeInTheDocument();
    expect(screen.getByTestId("artifact-tile")).toHaveAccessibleName("预览: page.html");
  });

  it("大于文本上限的文件不读文本", async () => {
    hostReturns({});
    render(<ArtifactTile item={item("big.log", { fileSize: 10 * 1024 * 1024 })} />);

    await waitFor(() =>
      expect(screen.getByTestId("artifact-tile")).toHaveAttribute("data-thumb-status", "noThumb"),
    );
    expect(callsOf(CMD.FS_READ_TEXT_HEAD)).toHaveLength(0);
  });

  it("resolve 失败：小块标为不可用、不出主操作按钮，也不读文本", async () => {
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.AGENT_OUTPUT_RESOLVE) throw new Error("gone");
      return undefined;
    });
    render(<ArtifactTile item={item("旧.md")} />);

    expect(await screen.findByText("文件已不在原位置")).toBeInTheDocument();
    const tile = screen.getByTestId("artifact-tile");
    expect(tile).toHaveAttribute("aria-disabled", "true");
    expect(screen.queryByRole("button", { name: "打开" })).toBeNull();
    for (const name of ["打开文件", "在文件夹中显示", "另存为"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(screen.getByRole("button", { name: "更多操作" })).toBeInTheDocument();
    expect(callsOf(CMD.FS_READ_TEXT_HEAD)).toHaveLength(0);
  });

  it("C2：标题叠在预览面上；悬停条摆出原有 3 个按钮加「⋯」，点按钮不触发主操作", async () => {
    hostReturns({});
    render(<ArtifactTile item={item("报表.xlsx", { title: "验收清单" })} />);
    const tile = screen.getByTestId("artifact-tile");
    await waitFor(() => expect(tile).toHaveAttribute("data-thumb-status", "noThumb"));

    // 整块就是预览面，没有预览面之外的标题栏。
    expect(tile.children).toHaveLength(1);
    expect(screen.getByText("验收清单")).toBeInTheDocument();

    const names = within(tile)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label"));
    expect(names).toEqual(["打开文件", "在文件夹中显示", "另存为", "更多操作"]);
    const openButton = screen.getByRole("button", { name: "打开文件" });
    expect(openButton).toHaveAttribute("title", "打开文件");
    expect(openButton.querySelector(".lucide-external-link")).not.toBeNull();

    fireEvent.click(openButton);
    await waitFor(() => expect(callsOf(CMD.AGENT_OUTPUT_OPEN)).toHaveLength(1));
    // 点按钮不冒泡到小块：主操作（按打开方式打开）不会跟着跑一次 resolve。
    expect(callsOf(CMD.FS_OPEN_IN_EXTERNAL_EDITOR)).toHaveLength(0);
  });

  it("插件包：悬停条是 4 个按钮，「安装」排第一", async () => {
    hostReturns({});
    render(<ArtifactTile item={item("writer-studio.seplugin")} />);
    const tile = screen.getByTestId("artifact-tile");
    await waitFor(() => expect(tile).toHaveAttribute("data-thumb-status", "noThumb"));

    const names = within(tile)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label"));
    expect(names).toEqual(["安装", "打开文件", "在文件夹中显示", "另存为", "更多操作"]);
  });
});
