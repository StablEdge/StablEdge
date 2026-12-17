/**
 * 图片加载失败收成一行提示：单张失败不再占大框；多张时失败的不占格子，在网格下方合成一行；
 * 加载中的占位不变，确认失败后才收起。登记图片、生图卡、截图、MCP 四处共用 ToolImageGrid。
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeState = vi.hoisted(() => ({ invokeCmd: vi.fn() }));

vi.mock("../../../platform/invoke", () => invokeState);
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) => {
      if (key === "tool.imageLoadFailed") return "图片无法加载";
      if (key === "tool.imagesLoadFailed") return `${options?.count ?? 0} 张图片无法加载`;
      return key;
    },
  }),
}));

import { CMD } from "../../../platform/commands";
import { ImageToolCallCard } from "./ImageToolCallCard";
import { ToolImageGrid } from "./ToolImageGrid";
import { revealTargetOf } from "./toolImages";
import {
  TOOL_IMAGE_FAILED_ALL,
  TOOL_IMAGE_FAILED_ATTR,
  TOOL_IMAGE_FAILED_SOME,
  TOOL_IMAGE_HIDE_WHEN_ALL_FAILED_CLASS,
  TOOL_IMAGE_HIDE_WHEN_ANY_FAILED_CLASS,
  TOOL_IMAGE_LAYOUT_GRID,
  TOOL_IMAGE_LAYOUT_SINGLE,
  TOOL_IMAGE_SINGLE_PLACEHOLDER_CLASS,
} from "./toolImageLayout";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const DIR = "C:\\conv\\t1\\out\\";
const OK_A = `${DIR}ok-a.png`;
const OK_B = `${DIR}ok-b.png`;
const OK_C = `${DIR}ok-c.png`;
const BAD_A = `${DIR}bad-a.png`;
const BAD_B = `${DIR}bad-b.png`;
const BAD_C = `${DIR}bad-c.png`;

/** 路径里带 `bad` 的缩略图和原图都读不到；在文件夹中显示照常成功。 */
function mockInvoke(): void {
  invokeState.invokeCmd.mockImplementation((cmd: string, args?: { path?: string }) => {
    if (cmd === CMD.FS_REVEAL_IN_EXPLORER) return Promise.resolve();
    if (args?.path?.includes("bad")) return Promise.reject(new Error("not found"));
    const thumbnail = { thumbnail_data_url: PNG };
    return Promise.resolve(cmd === CMD.FS_READ_IMAGE_THUMBNAIL ? thumbnail : PNG);
  });
}

function imageSet(): HTMLElement {
  return screen.getByTestId("tool-image-set");
}

describe("ToolImageGrid 加载失败收成一行提示", () => {
  beforeEach(() => {
    invokeState.invokeCmd.mockReset();
    mockInvoke();
  });

  it("加载中保持占位，确认失败后才收起", async () => {
    render(<ToolImageGrid paths={[BAD_A]} />);
    const thumb = screen.getByTestId("tool-image-thumb");
    expect(thumb.dataset.thumbStatus).toBe("loading");
    expect(thumb.className).toContain(TOOL_IMAGE_SINGLE_PLACEHOLDER_CLASS);
    expect(screen.queryByTestId("tool-image-failed")).toBeNull();
    expect(await screen.findByTestId("tool-image-failed")).toBeInTheDocument();
    expect(screen.queryByTestId("tool-image-thumb")).toBeNull();
  });

  it("单张失败：一行文字 + 文件名 + 在文件夹中显示，不占大框", async () => {
    const user = userEvent.setup();
    render(<ToolImageGrid paths={[BAD_A]} />);
    const line = await screen.findByTestId("tool-image-failed");
    expect(line).toHaveTextContent("图片无法加载");
    expect(screen.getByTestId("tool-image-failed-name")).toHaveTextContent("bad-a.png");
    expect(line).toHaveClass("text-caption", "text-fg-subtle");
    expect(screen.queryByTestId("tool-image-grid")).toBeNull();
    expect(imageSet().getAttribute(TOOL_IMAGE_FAILED_ATTR)).toBe(TOOL_IMAGE_FAILED_ALL);

    await user.click(screen.getByText("tool.revealInFolder"));
    expect(invokeState.invokeCmd).toHaveBeenCalledWith(CMD.FS_REVEAL_IN_EXPLORER, {
      path: BAD_A,
    });
  });

  it("多张部分失败：成功的照常排方格，失败的合成网格下方一行", async () => {
    render(<ToolImageGrid paths={[OK_A, BAD_A, OK_B, BAD_B, OK_C]} />);
    expect(await screen.findByText("2 张图片无法加载")).toBeInTheDocument();
    const grid = screen.getByTestId("tool-image-grid");
    expect(grid.dataset.layout).toBe(TOOL_IMAGE_LAYOUT_GRID);
    expect(grid.style.gridTemplateColumns).toBe("repeat(3, minmax(0, 1fr))");
    await waitFor(() => expect(screen.getAllByRole("img")).toHaveLength(3));
    expect(imageSet().getAttribute(TOOL_IMAGE_FAILED_ATTR)).toBe(TOOL_IMAGE_FAILED_SOME);
    expect(imageSet().lastElementChild).toBe(screen.getByTestId("tool-image-failed"));
  });

  it("多张只剩一张成功：按单张显示，失败的那张带文件名", async () => {
    render(<ToolImageGrid paths={[OK_A, BAD_A]} />);
    expect(await screen.findByTestId("tool-image-failed-name")).toHaveTextContent("bad-a.png");
    expect(screen.getByTestId("tool-image-grid").dataset.layout).toBe(TOOL_IMAGE_LAYOUT_SINGLE);
  });

  it("多张全部失败：只剩一行「N 张图片无法加载」", async () => {
    render(<ToolImageGrid paths={[BAD_A, BAD_B, BAD_C]} />);
    const line = await screen.findByTestId("tool-image-failed");
    expect(line).toHaveTextContent("3 张图片无法加载");
    expect(line.title).toBe([BAD_A, BAD_B, BAD_C].join("\n"));
    expect(screen.queryByTestId("tool-image-grid")).toBeNull();
    expect(screen.queryByTestId("tool-image-failed-name")).toBeNull();
    expect(imageSet().getAttribute(TOOL_IMAGE_FAILED_ATTR)).toBe(TOOL_IMAGE_FAILED_ALL);
  });

  it("缩略图读到了但浏览器解码失败，同样收成一行", async () => {
    render(<ToolImageGrid paths={[OK_A]} />);
    fireEvent.error(await screen.findByRole("img"));
    expect(await screen.findByTestId("tool-image-failed")).toHaveTextContent("ok-a.png");
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("在文件夹中显示：只在全是本机文件且同一文件夹时出现", () => {
    expect(revealTargetOf([BAD_A, BAD_B])).toBe(BAD_A);
    expect(revealTargetOf(["/conv/t1/in/a.png", "/conv/t1/in/b.png"])).toBe("/conv/t1/in/a.png");
    expect(revealTargetOf([BAD_A, "C:\\other\\b.png"])).toBeNull();
    expect(revealTargetOf(["https://example.com/a.png"])).toBeNull();
    expect(revealTargetOf([])).toBeNull();
  });

  it("没有可做的动作时只显示文字", async () => {
    render(<ToolImageGrid paths={[BAD_A, "D:\\elsewhere\\bad-x.png"]} />);
    expect(await screen.findByText("2 张图片无法加载")).toBeInTheDocument();
    expect(screen.queryByText("tool.revealInFolder")).toBeNull();
  });

  it("生图卡：图片失败时隐藏悬停的工具名和提示词浮层", async () => {
    render(
      <ImageToolCallCard
        label="创作图片"
        paths={[BAD_A]}
        status="success"
        creative={{ count: 1, aspectRatio: "1:1", prompt: "橘猫" }}
      />,
    );
    await screen.findByTestId("tool-image-failed");
    expect(screen.getByText("创作图片").parentElement).toHaveClass(
      TOOL_IMAGE_HIDE_WHEN_ALL_FAILED_CLASS,
    );
    expect(screen.getByText("橘猫").closest("[data-testid='creative-prompt-overlay']")).toHaveClass(
      TOOL_IMAGE_HIDE_WHEN_ANY_FAILED_CLASS,
    );
  });
});
