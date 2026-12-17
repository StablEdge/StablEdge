/**
 * 对话图片版式：单张按原图比例完整显示（不裁切，只限最大高度），多张是 1:1 方格居中裁切。
 * 登记图片、生图卡、截图、MCP 图片四个使用方共用同一套规则。
 */
import { render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeState = vi.hoisted(() => ({ invokeCmd: vi.fn() }));

vi.mock("../../../platform/invoke", () => invokeState);
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { ArtifactImageBlock } from "../../../features/chat/artifact-image/ArtifactImageBlock";
import { McpImageThumb } from "../../../features/abilities/mcp/chat/McpImageThumb";
import { ImageToolCallCard } from "./ImageToolCallCard";
import { ToolImageGrid } from "./ToolImageGrid";
import {
  TOOL_IMAGE_LAYOUT_GRID,
  TOOL_IMAGE_LAYOUT_SINGLE,
  TOOL_IMAGE_RATIO_PLACEHOLDER_WIDTH_CLASS,
  TOOL_IMAGE_RATIO_VAR,
  TOOL_IMAGE_SINGLE_MAX_HEIGHT_CLASS,
  TOOL_IMAGE_SINGLE_MAX_HEIGHT_REM,
  TOOL_IMAGE_SINGLE_MAX_HEIGHT_VH,
  TOOL_IMAGE_SINGLE_PLACEHOLDER_CLASS,
  TOOL_IMAGE_THUMB_EDGE_REM,
} from "./toolImageLayout";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const SQUARE = "C:\\conv\\t1\\out\\square.png";
const TALL = "C:\\conv\\t1\\out\\tall.png";
const WIDE = "C:\\conv\\t1\\out\\wide.png";
const ASPECT_CLASS_RE = /(^|\s)aspect-/;

function expectSingleImage(img: HTMLElement): void {
  expect(img.className).not.toMatch(ASPECT_CLASS_RE);
  expect(img).toHaveClass(TOOL_IMAGE_SINGLE_MAX_HEIGHT_CLASS, "object-contain", "max-w-full");
  expect(img).not.toHaveClass("object-cover");
  const thumb = img.closest("[data-testid='tool-image-thumb']");
  expect(thumb?.className).not.toMatch(ASPECT_CLASS_RE);
}

function singlePlaceholder(): HTMLElement {
  const box = screen.getByTestId("creative-image-placeholders").firstElementChild;
  if (!(box instanceof HTMLElement)) throw new Error("missing creative placeholder");
  return box;
}

function expectGridImage(img: HTMLElement): void {
  expect(img).toHaveClass("object-cover");
  expect(img.closest("[data-testid='tool-image-thumb']")).toHaveClass("aspect-square");
}

beforeEach(() => {
  invokeState.invokeCmd.mockReset();
  invokeState.invokeCmd.mockResolvedValue({ thumbnail_data_url: PNG });
});

describe("ToolImageGrid 版式", () => {
  it("单张：不套比例框、不限宽度，只限最大高度，object-contain 完整显示", async () => {
    render(<ToolImageGrid paths={[SQUARE]} />);
    const grid = screen.getByTestId("tool-image-grid");
    expect(grid.dataset.layout).toBe(TOOL_IMAGE_LAYOUT_SINGLE);
    expect(grid).not.toHaveClass("grid");
    expect(grid.className).not.toMatch(/max-w-(sm|md|lg|xl|2xl)/);
    expectSingleImage(await screen.findByRole("img"));
  });

  it("单张加载中：固定占位尺寸，不是比例框", () => {
    invokeState.invokeCmd.mockReturnValue(new Promise(() => {}));
    render(<ToolImageGrid paths={[SQUARE]} />);
    const thumb = screen.getByTestId("tool-image-thumb");
    expect(thumb.dataset.thumbStatus).toBe("loading");
    expect(thumb).toHaveClass("h-72", "max-w-full");
    expect(thumb.className).not.toMatch(ASPECT_CLASS_RE);
  });

  it("多张：1:1 方格，object-cover 居中裁切", async () => {
    render(<ToolImageGrid paths={[SQUARE, TALL, WIDE]} />);
    const grid = screen.getByTestId("tool-image-grid");
    expect(grid.dataset.layout).toBe(TOOL_IMAGE_LAYOUT_GRID);
    expect(grid.style.gridTemplateColumns).toBe("repeat(3, minmax(0, 1fr))");
    await waitFor(() => expect(screen.getAllByRole("img")).toHaveLength(3));
    screen.getAllByRole("img").forEach(expectGridImage);
  });

  it("多张加载中的格子同样是方格", () => {
    invokeState.invokeCmd.mockReturnValue(new Promise(() => {}));
    render(<ToolImageGrid paths={[SQUARE, TALL]} />);
    for (const thumb of screen.getAllByTestId("tool-image-thumb")) {
      expect(thumb).toHaveClass("aspect-square");
    }
  });
});

describe("四个使用方行为一致", () => {
  it("登记图片：单张完整显示，外层不再加宽度上限", async () => {
    render(<ArtifactImageBlock paths={[TALL]} />);
    expect(screen.getByTestId("artifact-image-block").className).toBe("");
    expectSingleImage(await screen.findByRole("img"));
  });

  it("登记图片：多张走方格", async () => {
    render(<ArtifactImageBlock paths={[SQUARE, WIDE]} />);
    await waitFor(() => expect(screen.getAllByRole("img")).toHaveLength(2));
    screen.getAllByRole("img").forEach(expectGridImage);
  });

  it("MCP 图片：单张完整显示", async () => {
    render(<McpImageThumb server="fs" paths={[WIDE]} />);
    const block = screen.getByTestId("mcp-image-thumbs");
    expectSingleImage(await within(block).findByRole("img"));
  });

  it("截图：单张完整显示，外框随图收缩", async () => {
    render(<ImageToolCallCard label="截取屏幕" paths={[WIDE]} status="success" />);
    const card = screen.getByTestId("image-tool-call-card");
    expect(card.firstElementChild).toHaveClass("w-fit", "max-w-full");
    expectSingleImage(await within(card).findByRole("img"));
  });

  it("生图结果：多张走方格", async () => {
    render(
      <ImageToolCallCard
        label="创作图片"
        paths={[SQUARE, TALL]}
        status="success"
        creative={{ count: 2, aspectRatio: "16:9", prompt: "橘猫" }}
      />,
    );
    await waitFor(() => expect(screen.getAllByRole("img")).toHaveLength(2));
    screen.getAllByRole("img").forEach(expectGridImage);
  });

  it("生图中：单张按请求比例占位，竖图按最大高度折算宽度", () => {
    const { rerender } = render(
      <ImageToolCallCard
        label="创作图片"
        paths={[]}
        status="running"
        creative={{ count: 1, aspectRatio: "16:9", prompt: "橘猫" }}
      />,
    );
    const wide = singlePlaceholder();
    expect(wide.style.aspectRatio).toBe("16 / 9");
    expect(wide).toHaveClass(TOOL_IMAGE_RATIO_PLACEHOLDER_WIDTH_CLASS, "max-w-full");
    expect(Number(wide.style.getPropertyValue(TOOL_IMAGE_RATIO_VAR))).toBeCloseTo(16 / 9);

    rerender(
      <ImageToolCallCard
        label="创作图片"
        paths={[]}
        status="running"
        creative={{ count: 1, aspectRatio: "1:2", prompt: "橘猫" }}
      />,
    );
    const tall = singlePlaceholder();
    expect(tall.style.aspectRatio).toBe("1 / 2");
    expect(tall.style.getPropertyValue(TOOL_IMAGE_RATIO_VAR)).toBe("0.5");
  });

  it("单张最大高度取 min(固定上限, 窗口高度百分比)，矮窗口里图片和占位都不占满可视区", () => {
    const maxHeight = `min(${TOOL_IMAGE_SINGLE_MAX_HEIGHT_REM}rem,${TOOL_IMAGE_SINGLE_MAX_HEIGHT_VH}vh)`;
    expect(TOOL_IMAGE_SINGLE_MAX_HEIGHT_CLASS).toBe(`max-h-[${maxHeight}]`);
    expect(TOOL_IMAGE_SINGLE_PLACEHOLDER_CLASS).toContain(TOOL_IMAGE_SINGLE_MAX_HEIGHT_CLASS);
    expect(TOOL_IMAGE_RATIO_PLACEHOLDER_WIDTH_CLASS).toBe(
      `w-[min(${TOOL_IMAGE_THUMB_EDGE_REM}rem,calc(${maxHeight}*var(${TOOL_IMAGE_RATIO_VAR})))]`,
    );
  });

  it("生图中：多张占位是方格", () => {
    render(
      <ImageToolCallCard
        label="创作图片"
        paths={[]}
        status="running"
        creative={{ count: 3, aspectRatio: "16:9", prompt: "橘猫" }}
      />,
    );
    const placeholders = screen.getByTestId("creative-image-placeholders");
    expect(placeholders.children).toHaveLength(3);
    for (const cell of Array.from(placeholders.children)) {
      expect(cell).toHaveClass("aspect-square");
    }
  });
});
