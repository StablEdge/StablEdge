/**
 * 图片类工具卡：截图 / 查看图片 / 视觉分析都以图片网格为主体直接可见，
 * 每行最多 4 张，点开走统一灯箱。
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeState = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
}));

vi.mock("./FileToolCallCard", () => ({
  FileToolCallCard: () => <div data-testid="file-tool-call-card" />,
}));
vi.mock("../../../platform/invoke", () => invokeState);
vi.mock("react-i18next", async () => {
  const common = (await import("../../../i18n/locales/zh-CN/common.json")).default;
  const labels: Record<string, string> = { ...common, "tool.imageLoadFailed": "图片无法加载" };
  const counted: Record<string, string> = {
    "tool.imageCount": "张",
    "tool.imagesLoadFailed": "张图片无法加载",
  };
  return {
    useTranslation: () => ({
      t: (key: string, options?: { count?: number }) =>
        counted[key] ? `${options?.count ?? 0} ${counted[key]}` : (labels[key] ?? key),
    }),
  };
});

import { ToolCallBlock } from "./ToolCallBlock";
import {
  currentMediaItem,
  useMediaViewerStore,
} from "../../../features/media/viewer/mediaViewerStore";
import { isExplorationToolPart } from "../MessageRenderBlocks";

const PNG = "data:image/png;base64,iVBORw0KGgo=";

function screenshotOutput(count: number): string {
  const lines = [`已截取 ${count}/${count} 块显示器。`];
  for (let i = 0; i < count; i += 1) {
    lines.push(`显示器 ${i}: shot-${i}.png (10 bytes)`, `路径: C:\\conv\\t1\\in\\shot-${i}.png`);
  }
  return lines.join("\n");
}

describe("ToolCallBlock image tools", () => {
  beforeEach(() => {
    invokeState.invokeCmd.mockReset();
    invokeState.invokeCmd.mockResolvedValue({ thumbnail_data_url: PNG });
    useMediaViewerStore.getState().close();
  });

  it("take_screenshot 多屏：图片网格直接可见，每行最多 4 列", async () => {
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "shot",
            toolName: "take_screenshot",
            input: "{}",
            output: screenshotOutput(6),
          },
        ]}
      />,
    );

    expect(screen.getByText("截取屏幕")).toBeInTheDocument();
    expect(screen.getByText("6 张")).toBeInTheDocument();
    const grid = screen.getByTestId("tool-image-grid");
    expect(grid.style.gridTemplateColumns).toBe("repeat(4, minmax(0, 1fr))");
    expect(screen.getAllByTestId("tool-image-thumb")).toHaveLength(6);
    await waitFor(() => expect(screen.getAllByRole("img")).toHaveLength(6));
    expect(invokeState.invokeCmd).toHaveBeenCalledWith("fs_read_image_thumbnail", {
      path: "C:\\conv\\t1\\in\\shot-0.png",
    });
  });

  it("单张截图按原图比例单独显示，点开进入灯箱", async () => {
    const user = userEvent.setup();
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "shot",
            toolName: "browser",
            input: '{"action":"screenshot"}',
            output: "浏览器截图已保存: browser.png (10 bytes)\n路径: /conv/t1/in/browser.png",
          },
        ]}
      />,
    );

    expect(screen.getByText("截取网页")).toBeInTheDocument();
    expect(screen.getByTestId("tool-image-grid").dataset.layout).toBe("single");
    const thumb = await screen.findByRole("img");
    expect(thumb).toHaveClass("object-contain");
    await user.click(thumb);
    expect(currentMediaItem(useMediaViewerStore.getState())).toMatchObject({
      path: "/conv/t1/in/browser.png",
      name: "browser.png",
    });
  });

  it("截图执行中只有头部转圈，没有空网格；失败时直接显示错误", () => {
    const { container, rerender } = render(
      <ToolCallBlock calls={[{ toolCallId: "shot", toolName: "take_screenshot", input: "{}" }]} />,
    );
    expect(screen.queryByTestId("tool-image-grid")).not.toBeInTheDocument();
    expect(container.querySelector(".animate-spin")).not.toBeNull();

    rerender(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "shot",
            toolName: "take_screenshot",
            input: "{}",
            output: "Error: 截图失败: no display",
            failed: true,
          },
        ]}
      />,
    );
    expect(screen.getByText(/no display/)).toBeInTheDocument();
  });

  it("analyze_image：图片来自入参，模型回答直接跟在图片下面", async () => {
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "vision",
            toolName: "analyze_image",
            input: '{"path":"/conv/t1/in/cat.jpg","question":"这是什么"}',
            output: "一只橘猫趴在键盘上。",
          },
        ]}
      />,
    );
    expect(screen.getByText("分析图片")).toBeInTheDocument();
    expect(screen.getAllByTestId("tool-image-thumb")).toHaveLength(1);
    expect(screen.getByText("一只橘猫趴在键盘上。")).toBeInTheDocument();
  });

  it("view_image：缩略图都读不到时合成一行提示，不占大框", async () => {
    invokeState.invokeCmd.mockRejectedValue(new Error("not found"));
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "view",
            toolName: "view_image",
            input: '{"paths":["/conv/t1/in/a.png","/conv/t1/in/b.png"]}',
          },
        ]}
      />,
    );
    expect(screen.getByText("查看图片")).toBeInTheDocument();
    expect(screen.getByText("2 张")).toBeInTheDocument();
    await act(async () => {
      await Promise.resolve();
    });
    expect(await screen.findByText("2 张图片无法加载")).toBeInTheDocument();
    expect(screen.queryAllByTestId("tool-image-thumb")).toHaveLength(0);
  });

  it("截图不再被折进「探索」块", () => {
    const part = {
      type: "tool_call" as const,
      seqNo: 1,
      toolCalls: [
        { toolCallId: "a", toolName: "browser", input: '{"action":"navigate","url":"x"}' },
        { toolCallId: "b", toolName: "browser", input: '{"action":"screenshot"}' },
      ],
    };
    expect(isExplorationToolPart(part as never)).toBe(false);
    expect(
      isExplorationToolPart({
        ...part,
        toolCalls: [part.toolCalls[0]],
      } as never),
    ).toBe(true);
    expect(
      isExplorationToolPart({
        ...part,
        toolCalls: [{ toolCallId: "c", toolName: "browser_screenshot", input: "{}" }],
      } as never),
    ).toBe(false);
  });
});
