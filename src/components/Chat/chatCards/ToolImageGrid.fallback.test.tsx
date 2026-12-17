/**
 * 0045：宿主缩略图读不了（webp 超过原样回传上限、超大 PNG 等返回空串）时改读原图；
 * 原图也读不到才算失败；失败后收成一行提示，文件名仍能点开进入查看器。
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeState = vi.hoisted(() => ({ invokeCmd: vi.fn() }));

vi.mock("../../../platform/invoke", () => invokeState);
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => (key === "tool.imageLoadFailed" ? "图片无法加载" : key),
  }),
}));

import { ToolImageGrid } from "./ToolImageGrid";
import {
  currentMediaItem,
  useMediaViewerStore,
} from "../../../features/media/viewer/mediaViewerStore";

const WEBP = "data:image/webp;base64,UklGRg==";
const PATH = "C:\\conv\\t1\\out\\creative-image-task-1.webp";

describe("ToolImageGrid 缩略图回退", () => {
  beforeEach(() => {
    invokeState.invokeCmd.mockReset();
    useMediaViewerStore.getState().close();
  });

  it("宿主缩略图为空串时改读原图显示", async () => {
    invokeState.invokeCmd.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "fs_read_image_thumbnail" ? { thumbnail_data_url: "" } : WEBP),
    );
    render(<ToolImageGrid paths={[PATH]} />);
    const img = await screen.findByRole("img");
    expect(img).toHaveAttribute("src", WEBP);
    expect(invokeState.invokeCmd).toHaveBeenCalledWith("fs_read_as_data_url", { path: PATH });
  });

  it("缩略图命令报错时同样回退到原图", async () => {
    invokeState.invokeCmd.mockImplementation((cmd: string) =>
      cmd === "fs_read_image_thumbnail" ? Promise.reject(new Error("boom")) : Promise.resolve(WEBP),
    );
    render(<ToolImageGrid paths={[PATH]} />);
    expect(await screen.findByRole("img")).toHaveAttribute("src", WEBP);
  });

  it("原图也读不到：收成一行提示，点文件名仍进入查看器", async () => {
    const user = userEvent.setup();
    invokeState.invokeCmd.mockRejectedValue(new Error("not found"));
    render(<ToolImageGrid paths={[PATH]} />);
    expect(await screen.findByText("图片无法加载")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId("tool-image-thumb")).toBeNull());
    await user.click(screen.getByTestId("tool-image-failed-name"));
    expect(currentMediaItem(useMediaViewerStore.getState())).toMatchObject({
      path: PATH,
      name: "creative-image-task-1.webp",
    });
  });
});
