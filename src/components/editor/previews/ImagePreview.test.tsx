import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { MediaItem } from "../../../features/media/viewer/mediaViewerTypes";
import { ImagePreview } from "./ImagePreview";

const menu = vi.hoisted(() => ({ props: null as null | Record<string, unknown> }));

vi.mock("../../../features/media/menu/MediaMenuItems", () => ({
  MediaContextMenu: (props: Record<string, unknown>) => {
    menu.props = props;
    return <div data-testid="media-context-menu" />;
  },
}));

describe("ImagePreview", () => {
  // 需求变更（用户 11-17 11:45）：图片上普通滚轮直接缩放，不用再按 Ctrl；Ctrl/Cmd + 滚轮同样缩放。
  it("zooms on a plain wheel as well as with Ctrl/Cmd", () => {
    render(<ImagePreview dataUrl="data:image/png;base64,xxx" name="diagram.png" />);
    const viewport = screen.getByTestId("editor-image-preview");

    expect(viewport).toHaveAttribute("aria-label", "diagram.png · 100% · 0°");
    const plain = fireEvent.wheel(viewport, { deltaY: -100, clientX: 20, clientY: 20 });
    expect(plain).toBe(false);
    expect(viewport).toHaveAttribute("aria-label", "diagram.png · 111% · 0°");
    fireEvent.wheel(viewport, { deltaY: 100, clientX: 20, clientY: 20, ctrlKey: true });
    expect(viewport).toHaveAttribute("aria-label", "diagram.png · 100% · 0°");
    fireEvent.wheel(viewport, { deltaY: -100, clientX: 20, clientY: 20, metaKey: true });
    expect(viewport).toHaveAttribute("aria-label", "diagram.png · 111% · 0°");
    expect(viewport.parentElement).toHaveClass("p-1.5");
  });

  it("zooms, rotates, and pans with the middle mouse button", () => {
    render(<ImagePreview dataUrl="data:image/png;base64,xxx" name="diagram.png" />);
    const viewport = screen.getByTestId("editor-image-preview");

    fireEvent.click(screen.getByRole("button", { name: "preview.zoomIn" }));
    expect(viewport).toHaveAttribute("aria-label", "diagram.png · 125% · 0°");
    fireEvent.click(screen.getByRole("button", { name: "preview.rotateRight" }));
    expect(viewport).toHaveAttribute("aria-label", "diagram.png · 125% · 90°");
    fireEvent.click(screen.getByRole("button", { name: "preview.rotateLeft" }));
    expect(viewport).toHaveAttribute("aria-label", "diagram.png · 125% · 0°");

    viewport.scrollLeft = 80;
    viewport.scrollTop = 60;
    fireEvent.pointerDown(viewport, { button: 1, pointerId: 7, clientX: 100, clientY: 100 });
    expect(viewport).toHaveClass("cursor-grabbing");
    fireEvent.pointerMove(viewport, { pointerId: 7, clientX: 70, clientY: 80 });
    expect(viewport.scrollLeft).toBe(110);
    expect(viewport.scrollTop).toBe(80);
    fireEvent.pointerUp(viewport, { pointerId: 7 });
    expect(viewport).not.toHaveClass("cursor-grabbing");
  });

  it("opens the shared media menu on right-click for a file on disk", () => {
    render(
      <ImagePreview
        dataUrl="data:image/svg+xml;base64,PHN2Zy8+"
        name="logo.svg"
        path="D:/proj/logo.svg"
        threadId="t1"
      />,
    );
    const event = fireEvent.contextMenu(screen.getByTestId("editor-image-preview"), {
      clientX: 30,
      clientY: 40,
    });
    expect(event).toBe(false);
    expect(screen.getByTestId("media-context-menu")).toBeInTheDocument();
    const item = menu.props?.item as MediaItem;
    expect(item).toMatchObject({
      kind: "image",
      name: "logo.svg",
      path: "D:/proj/logo.svg",
      src: "data:image/svg+xml;base64,PHN2Zy8+",
    });
    expect(menu.props).toMatchObject({ threadId: "t1", anchor: { x: 30, y: 40 } });
  });

  it("lets the menu read the file by path instead of the preview url", () => {
    render(
      <ImagePreview
        dataUrl="blob:svg-1"
        name="logo.svg"
        path="D:/proj/logo.svg"
        threadId="t1"
        testId="custom-preview"
        menuReadsPath
      />,
    );
    fireEvent.contextMenu(screen.getByTestId("custom-preview"), { clientX: 5, clientY: 6 });
    const item = menu.props?.item as MediaItem;
    expect(item).toMatchObject({ kind: "image", name: "logo.svg", path: "D:/proj/logo.svg" });
    expect(item.src).toBeUndefined();
    expect(menu.props).toMatchObject({ threadId: "t1", anchor: { x: 5, y: 6 } });
  });

  it("keeps the zoom across url changes with a reset key and reports decode errors", () => {
    const onImageError = vi.fn();
    const { rerender } = render(
      <ImagePreview
        dataUrl="blob:svg-1"
        name="logo.svg"
        resetKey="D:/proj/logo.svg"
        onImageError={onImageError}
        testId="custom-preview"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "preview.zoomIn" }));
    rerender(
      <ImagePreview
        dataUrl="blob:svg-2"
        name="logo.svg"
        resetKey="D:/proj/logo.svg"
        onImageError={onImageError}
        testId="custom-preview"
      />,
    );
    const viewport = screen.getByTestId("custom-preview");
    expect(viewport).toHaveAttribute("aria-label", "logo.svg · 125% · 0°");

    const image = viewport.querySelector("img");
    if (!image) throw new Error("preview image missing");
    fireEvent.error(image);
    expect(onImageError).toHaveBeenCalledTimes(1);
  });

  it("leaves right-click alone when there is no file path", () => {
    render(<ImagePreview dataUrl="data:image/png;base64,xxx" name="diagram.png" />);
    const event = fireEvent.contextMenu(screen.getByTestId("editor-image-preview"));
    expect(event).toBe(true);
    expect(screen.queryByTestId("media-context-menu")).toBeNull();
  });
});
