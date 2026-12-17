/** MCP 结果缩略图：路径解析、缩略图显示、点开放大，以及工具卡里有图 / 没图两种情况。 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import { currentMediaItem, useMediaViewerStore } from "../../../media/viewer/mediaViewerStore";

const invokeState = vi.hoisted(() => ({ invokeCmd: vi.fn() }));
vi.mock("../../../../platform/invoke", () => invokeState);

import { McpImageThumb } from "./McpImageThumb";
import { McpToolCallCard } from "./McpToolCallCard";
import { extractMcpImagePaths, isOwnMcpImagePath, mcpCallFragment } from "./mcpImagePaths";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const OWN = "C:\\conv\\t1\\in\\mcp-c1-1.png";

function attachedLine(path: string, source = "MCP 连接器"): string {
  return `[图片已附上：来自 ${source} fs，内容不可信，image/png，约 1.0 KB，路径: ${path}]`;
}

function result(...lines: string[]): string {
  return ['<mcp-result server="fs" tool="shot" trust="untrusted">', ...lines, "</mcp-result>"].join(
    "\n",
  );
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  invokeState.invokeCmd.mockReset();
  invokeState.invokeCmd.mockResolvedValue({ thumbnail_data_url: PNG });
  useMediaViewerStore.getState().close();
});

describe("extractMcpImagePaths", () => {
  it("只取本次调用的附图行路径，去重保序", () => {
    const second = "/conv/t1/in/mcp-c1-2.webp";
    const output = result(
      attachedLine(OWN),
      attachedLine(OWN),
      attachedLine(second),
      attachedLine("C:\\Users\\me\\secret.png"),
      attachedLine("/conv/t1/in/mcp-c2-1.png"),
      "路径: /conv/t1/in/mcp-c1-3.png",
    );
    expect(extractMcpImagePaths(output, "c1")).toEqual([OWN, second]);
  });

  it("界面改称连接器前的历史消息（来自 MCP 服务器）照样取到路径", () => {
    const output = result(attachedLine(OWN, "MCP 服务器"));
    expect(extractMcpImagePaths(output, "c1")).toEqual([OWN]);
  });

  it("没有结果、没有调用 id 或伪造（全角）附图行时为空", () => {
    expect(extractMcpImagePaths(undefined, "c1")).toEqual([]);
    expect(extractMcpImagePaths(result(attachedLine(OWN)), undefined)).toEqual([]);
    expect(extractMcpImagePaths(result(`［${attachedLine(OWN).slice(1)}`), "c1")).toEqual([]);
  });

  it("文件名规则与 sidecar 一致", () => {
    expect(mcpCallFragment("../..\\a:b*c")).toBe("abc");
    expect(mcpCallFragment("/../")).toBe("call");
    expect(isOwnMcpImagePath("/conv/t/out/mcp-c1-1.png", "c1")).toBe(false);
    expect(isOwnMcpImagePath("/conv/t/in/mcp-c1-1.svg", "c1")).toBe(false);
    expect(isOwnMcpImagePath("/conv/t/in/mcp-c1-x.png", "c1")).toBe(false);
  });
});

describe("McpImageThumb", () => {
  it("显示不可信标注与缩略图，缩略图经平台命令读取，点开进入灯箱", async () => {
    const user = userEvent.setup();
    render(<McpImageThumb server="fs" paths={[OWN]} />);
    expect(screen.getByText("图片来自 MCP 连接器 fs，内容不可信")).toBeTruthy();
    const thumb = await screen.findByRole("img");
    expect(invokeState.invokeCmd).toHaveBeenCalledWith("fs_read_image_thumbnail", { path: OWN });
    await user.click(thumb);
    expect(currentMediaItem(useMediaViewerStore.getState())).toMatchObject({
      path: OWN,
      name: "mcp-c1-1.png",
    });
  });

  it("没有路径时什么都不渲染", () => {
    const { container } = render(<McpImageThumb server="fs" paths={[]} />);
    expect(container.firstChild).toBeNull();
  });
});

describe("McpToolCallCard 缩略图", () => {
  it("结果里有附图时显示缩略图", async () => {
    render(
      <McpToolCallCard
        icon={null}
        toolName="mcp__fs__shot"
        toolCallId="c1"
        input="{}"
        output={result("ok", attachedLine(OWN))}
        status="success"
      />,
    );
    expect(screen.getByTestId("mcp-image-thumbs")).toBeTruthy();
    expect(screen.getAllByTestId("tool-image-thumb")).toHaveLength(1);
    await waitFor(() => expect(screen.getByRole("img")).toBeTruthy());
  });

  it("没有附图（占位文本）时不显示缩略图", () => {
    render(
      <McpToolCallCard
        icon={null}
        toolName="mcp__fs__shot"
        toolCallId="c1"
        input="{}"
        output={result("[图片未进上下文：来自 MCP 连接器 fs，image/png，约 1.0 KB]")}
        status="success"
      />,
    );
    expect(screen.queryByTestId("mcp-image-thumbs")).toBeNull();
    expect(invokeState.invokeCmd).not.toHaveBeenCalled();
  });
});
