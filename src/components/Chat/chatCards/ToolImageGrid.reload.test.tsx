/**
 * 工具还在跑时卡片按入参路径预览，文件可能还没落盘：第一次读失败后，工具状态一变就重读失败的图；
 * 已显示的图不重读（不闪）。以前失败状态一直留着，卡片显示「无法加载」、点开查看器却能看。
 */
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeState = vi.hoisted(() => ({ invokeCmd: vi.fn() }));

vi.mock("../../../platform/invoke", () => invokeState);
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { CMD } from "../../../platform/commands";
import { ImageToolCallCard } from "./ImageToolCallCard";
import { ToolImageGrid } from "./ToolImageGrid";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const LATE = "C:\\conv\\t1\\out\\late.png";
const READY = "C:\\conv\\t1\\out\\ready.png";

/** `late.png` 在 `written` 之前读不到；其余文件一直在。 */
function mockFiles(state: { written: boolean }): void {
  invokeState.invokeCmd.mockImplementation((cmd: string, args?: { path?: string }) => {
    if (args?.path === LATE && !state.written) return Promise.reject(new Error("not found"));
    const thumbnail = { thumbnail_data_url: PNG };
    return Promise.resolve(cmd === CMD.FS_READ_IMAGE_THUMBNAIL ? thumbnail : PNG);
  });
}

function thumbReads(path: string): number {
  return invokeState.invokeCmd.mock.calls.filter(
    ([cmd, args]) => cmd === CMD.FS_READ_IMAGE_THUMBNAIL && args?.path === path,
  ).length;
}

describe("ToolImageGrid 状态变化后重读失败的图", () => {
  beforeEach(() => {
    invokeState.invokeCmd.mockReset();
  });

  it("首次读失败，工具从 running 变成 success 后重读成功并显示图片", async () => {
    const files = { written: false };
    mockFiles(files);
    const view = render(<ImageToolCallCard label="查看图片" paths={[LATE]} status="running" />);
    expect(await screen.findByTestId("tool-image-failed")).toBeInTheDocument();

    files.written = true;
    view.rerender(<ImageToolCallCard label="查看图片" paths={[LATE]} status="success" />);

    expect(await screen.findByRole("img")).toHaveAttribute("src", PNG);
    expect(screen.queryByTestId("tool-image-failed")).toBeNull();
  });

  it("只重读失败的图，已显示的不重读", async () => {
    const files = { written: false };
    mockFiles(files);
    const view = render(<ToolImageGrid paths={[READY, LATE]} reloadKey="running" />);
    expect(await screen.findByTestId("tool-image-failed")).toBeInTheDocument();
    expect(await screen.findByRole("img")).toHaveAttribute("src", PNG);
    const readyReads = thumbReads(READY);

    files.written = true;
    view.rerender(<ToolImageGrid paths={[READY, LATE]} reloadKey="success" />);

    await waitFor(() => expect(screen.getAllByRole("img")).toHaveLength(2));
    expect(thumbReads(READY)).toBe(readyReads);
    expect(thumbReads(LATE)).toBe(2);
  });

  it("状态不变时不重读", async () => {
    mockFiles({ written: false });
    const view = render(<ToolImageGrid paths={[LATE]} reloadKey="running" />);
    expect(await screen.findByTestId("tool-image-failed")).toBeInTheDocument();
    view.rerender(<ToolImageGrid paths={[LATE]} reloadKey="running" />);
    expect(thumbReads(LATE)).toBe(1);
  });
});
