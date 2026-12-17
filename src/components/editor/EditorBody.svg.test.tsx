import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newFileTab } from "../../stores/editorTabs";
import { EditorBody } from "./EditorBody";
import { SVG_PREVIEW_TEST_ID } from "./previews/SvgPreview";

vi.mock("../../platform/invoke", () => ({
  invokeCmd: vi.fn(async () => undefined),
  CommandError: { is: () => false },
}));

vi.mock("./MonacoEditor", () => ({
  MonacoEditor: ({ path, value }: { path: string; value: string }) => (
    <div data-testid="monaco-stub" data-path={path} data-value={value} />
  ),
}));

type MenuProps = Record<string, unknown>;
const menu = vi.hoisted(() => ({ props: null as MenuProps | null }));
/** 经函数读取：测试里先写了 `menu.props = null`，直接读会被 TS 收窄成 null。 */
const lastMenuProps = (): MenuProps | null => menu.props;

vi.mock("../../features/media/menu/MediaMenuItems", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/media/menu/MediaMenuItems")>()),
  MediaContextMenu: (props: Record<string, unknown>) => {
    menu.props = props;
    return <div data-testid="media-context-menu" />;
  },
}));

const PATH = "/ws/icons/logo.svg";
const SOURCE = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>';
const BLOB_URL = "blob:editor-svg";

const originalCreate = URL.createObjectURL;
const originalRevoke = URL.revokeObjectURL;

beforeEach(() => {
  URL.createObjectURL = vi.fn<(blob: Blob) => string>(() => BLOB_URL);
  URL.revokeObjectURL = vi.fn<(url: string) => void>();
});

afterEach(() => {
  URL.createObjectURL = originalCreate;
  URL.revokeObjectURL = originalRevoke;
});

function renderSvgTab(preview: boolean, threadId: string | null = null) {
  const tab = { ...newFileTab(PATH), loading: false, content: SOURCE, original: SOURCE };
  render(
    <EditorBody
      tab={tab}
      preview={preview}
      threadId={threadId}
      onChange={() => undefined}
      onSave={() => undefined}
      onSelectionCharsChange={() => undefined}
    />,
  );
  return tab;
}

describe("EditorBody svg tabs", () => {
  it("opens svg as an editable text tab instead of a binary image", () => {
    const tab = renderSvgTab(true);
    expect(tab.fileKind).toBe("text");
    expect(tab.dataUrl).toBeNull();
  });

  it("preview renders the buffer through the svg preview", () => {
    renderSvgTab(true);
    const image = screen.getByTestId(SVG_PREVIEW_TEST_ID).querySelector("img");
    expect(image).toHaveAttribute("src", BLOB_URL);
    expect(screen.queryByText("file.binaryUnsupported")).toBeNull();
  });

  it("preview right-click menu gets the tab path and thread", () => {
    menu.props = null;
    renderSvgTab(true, "t1");
    fireEvent.contextMenu(screen.getByTestId(SVG_PREVIEW_TEST_ID));
    expect(screen.getByTestId("media-context-menu")).toBeInTheDocument();
    expect(lastMenuProps()?.item).toMatchObject({ kind: "image", path: PATH });
    expect(lastMenuProps()?.threadId).toBe("t1");
  });

  it("source mode edits the svg in the text editor", async () => {
    renderSvgTab(false);
    const editor = await screen.findByTestId("monaco-stub");
    expect(editor).toHaveAttribute("data-path", PATH);
    expect(editor).toHaveAttribute("data-value", SOURCE);
    expect(screen.queryByTestId(SVG_PREVIEW_TEST_ID)).toBeNull();
  });
});
