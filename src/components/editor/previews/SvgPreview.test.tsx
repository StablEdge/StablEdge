import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaItem } from "../../../features/media/viewer/mediaViewerTypes";
import { canPreview } from "../constants";
import { SVG_PREVIEW_TEST_ID, SVG_RENDER_FAILED_TEST_ID, SvgPreview } from "./SvgPreview";
import { isSvgPath, SVG_MIME } from "./svgPreviewSource";

const PATH = "D:/work/logo.svg";
const NAME = "logo.svg";
const SOURCE = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect/></svg>';
const UNSAFE_SOURCE =
  '<svg xmlns="http://www.w3.org/2000/svg"><script>window.__svgRan = true</script></svg>';

const menu = vi.hoisted(() => ({ props: null as null | Record<string, unknown> }));

vi.mock("../../../features/media/menu/MediaMenuItems", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../features/media/menu/MediaMenuItems")>()),
  MediaContextMenu: (props: Record<string, unknown>) => {
    menu.props = props;
    return <div data-testid="media-context-menu" />;
  },
}));

const originalCreate = URL.createObjectURL;
const originalRevoke = URL.revokeObjectURL;
let counter = 0;
const createObjectURL = vi.fn<(blob: Blob) => string>(() => {
  counter += 1;
  return `blob:svg-${counter}`;
});
const revokeObjectURL = vi.fn<(url: string) => void>();

beforeEach(() => {
  counter = 0;
  menu.props = null;
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  URL.createObjectURL = createObjectURL;
  URL.revokeObjectURL = revokeObjectURL;
});

afterEach(() => {
  URL.createObjectURL = originalCreate;
  URL.revokeObjectURL = originalRevoke;
});

function previewImage(): HTMLImageElement {
  const image = screen.getByTestId(SVG_PREVIEW_TEST_ID).querySelector("img");
  if (!image) throw new Error("svg preview image missing");
  return image;
}

describe("svg preview routing", () => {
  it("offers preview / source for svg files", () => {
    expect(isSvgPath(PATH)).toBe(true);
    expect(isSvgPath("D:/work/LOGO.SVG")).toBe(true);
    expect(isSvgPath("cloud://uuid/logo.svg")).toBe(true);
    expect(isSvgPath("D:/work/logo.png")).toBe(false);
    expect(canPreview(PATH)).toBe(true);
  });
});

describe("SvgPreview", () => {
  it("renders the source through an image/svg+xml blob URL in an <img>", () => {
    const { container, unmount } = render(
      <SvgPreview content={UNSAFE_SOURCE} path={PATH} name={NAME} />,
    );

    expect(previewImage()).toHaveAttribute("src", "blob:svg-1");
    const blob = createObjectURL.mock.calls[0]?.[0];
    expect(blob).toBeInstanceOf(Blob);
    expect(blob?.type).toBe(SVG_MIME);
    // 源码不内联进 DOM：页面里没有来自文件的 <script>。
    expect(container.querySelector("script")).toBeNull();

    unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:svg-1");
  });

  it("redraws on edits, revokes the old URL, and keeps the zoom", () => {
    const { rerender } = render(<SvgPreview content={SOURCE} path={PATH} name={NAME} />);
    fireEvent.click(screen.getByRole("button", { name: "preview.zoomIn" }));
    const viewport = screen.getByTestId(SVG_PREVIEW_TEST_ID);
    expect(viewport).toHaveAttribute("aria-label", `${NAME} · 125% · 0°`);

    rerender(<SvgPreview content={`${SOURCE}\n`} path={PATH} name={NAME} />);

    expect(previewImage()).toHaveAttribute("src", "blob:svg-2");
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:svg-1");
    expect(screen.getByTestId(SVG_PREVIEW_TEST_ID)).toHaveAttribute(
      "aria-label",
      `${NAME} · 125% · 0°`,
    );
  });

  it("shows a notice while the source cannot be decoded and clears it after a fix", () => {
    const { rerender } = render(<SvgPreview content="<svg" path={PATH} name={NAME} />);
    expect(screen.queryByTestId(SVG_RENDER_FAILED_TEST_ID)).toBeNull();

    fireEvent.error(previewImage());
    expect(screen.getByTestId(SVG_RENDER_FAILED_TEST_ID)).toBeInTheDocument();

    rerender(<SvgPreview content={SOURCE} path={PATH} name={NAME} />);
    expect(screen.queryByTestId(SVG_RENDER_FAILED_TEST_ID)).toBeNull();
  });

  it("right-click opens the media menu for the svg file on disk", () => {
    render(<SvgPreview content={SOURCE} path={PATH} name={NAME} threadId="t1" />);
    fireEvent.contextMenu(screen.getByTestId(SVG_PREVIEW_TEST_ID), { clientX: 12, clientY: 34 });

    expect(screen.getByTestId("media-context-menu")).toBeInTheDocument();
    const item = menu.props?.item as MediaItem;
    expect(item).toMatchObject({ kind: "image", name: NAME, path: PATH });
    // 转换 / 复制按路径读原 svg，不用会被回收的 blob 地址。
    expect(item.src).toBeUndefined();
    expect(menu.props).toMatchObject({ threadId: "t1", anchor: { x: 12, y: 34 } });
  });
});
