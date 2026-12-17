import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FileViewControls } from "./FileViewControls";
import { useFilePreviewModeStore, type FileViewMode } from "../../stores/filePreviewModeStore";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";

vi.mock("../../platform/invoke", () => ({
  invokeCmd: vi.fn(async () => undefined),
  CommandError: { is: () => false },
}));

function renderControls(path: string, mode: FileViewMode, onModeChange = vi.fn()) {
  render(
    <FileViewControls
      path={path}
      mode={mode}
      onModeChange={onModeChange}
      onPreviewInBrowserTab={() => undefined}
    />,
  );
  return onModeChange;
}

const checked = (mode: FileViewMode) =>
  screen.getByTestId(`file-view-mode-${mode}`).getAttribute("aria-checked");

beforeEach(() => {
  useFilePreviewModeStore.setState({ defaultMode: "preview", modeByPath: {} });
  vi.mocked(invokeCmd).mockClear();
});

describe("FileViewControls · 三段", () => {
  it.each<FileViewMode>(["preview", "code", "split"])(
    "mode=%s 时只有对应一段 aria-checked",
    (mode) => {
      renderControls("/ws/a.html", mode);
      for (const option of ["preview", "code", "split"] as const) {
        expect(checked(option)).toBe(String(option === mode));
      }
    },
  );

  it("点并排回调 split；点已选中的一段不回调", () => {
    const onModeChange = renderControls("/ws/a.html", "code");
    fireEvent.click(screen.getByTestId("file-view-mode-split"));
    expect(onModeChange).toHaveBeenCalledWith("split");
    fireEvent.click(screen.getByTestId("file-view-mode-code"));
    expect(onModeChange).toHaveBeenCalledTimes(1);
  });

  it("非 HTML 文件不显示「打开方式」；不可预览的文件整组不显示", () => {
    renderControls("/ws/a.md", "split");
    expect(screen.getByTestId("file-view-mode-split")).toBeInTheDocument();
    expect(screen.queryByTestId("file-open-in-browser-menu")).toBeNull();
  });

  it("不可预览的文件不渲染控件", () => {
    renderControls("/ws/a.ts", "code");
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });

  it("HTML 的「打开方式」里「在右侧分屏用浏览器预览」排在「在浏览器标签预览」后，点击回调", () => {
    const onSide = vi.fn();
    const onTab = vi.fn();
    render(
      <FileViewControls
        path="/ws/a.html"
        mode="code"
        onModeChange={() => undefined}
        onPreviewInBrowserTab={onTab}
        onPreviewInBrowserToSide={onSide}
      />,
    );
    fireEvent.click(screen.getByTestId("file-open-in-browser-menu"));
    const tabItem = screen.getByTestId("file-open-browser-tab");
    const sideItem = screen.getByTestId("file-open-browser-side");
    expect(tabItem.compareDocumentPosition(sideItem) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    fireEvent.click(sideItem);
    expect(onSide).toHaveBeenCalledTimes(1);
    expect(onTab).not.toHaveBeenCalled();
  });

  it("没传右侧分屏回调（如对话临时预览窗）时不显示该项", () => {
    renderControls("/ws/a.html", "code");
    fireEvent.click(screen.getByTestId("file-open-in-browser-menu"));
    expect(screen.getByTestId("file-open-browser-tab")).toBeInTheDocument();
    expect(screen.queryByTestId("file-open-browser-side")).toBeNull();
  });

  it("非 HTML 文件即使传了右侧分屏回调也不出现该项", () => {
    render(
      <FileViewControls
        path="/ws/a.md"
        mode="code"
        onModeChange={() => undefined}
        onPreviewInBrowserTab={() => undefined}
        onPreviewInBrowserToSide={() => undefined}
      />,
    );
    expect(screen.queryByTestId("file-open-in-browser-menu")).toBeNull();
    expect(screen.queryByTestId("file-open-browser-side")).toBeNull();
  });

  it("HTML 有「在系统浏览器打开」快捷按钮，点击用系统浏览器打开；地球下拉里不再重复这一项", () => {
    renderControls("/ws/a.html", "preview");
    fireEvent.click(screen.getByTestId("file-open-in-browser-menu"));
    const buttons = screen.getAllByTestId("file-open-system-browser");
    expect(buttons).toHaveLength(1);
    expect(buttons[0].tagName).toBe("BUTTON");
    expect(screen.getByTestId("file-open-in-browser-menu")).not.toContainElement(buttons[0]);
    fireEvent.click(buttons[0]);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.FS_OPEN_IN_BROWSER, { path: "/ws/a.html" });
  });

  it("systemBrowserButton=false 时不渲染快捷按钮（由调用方自己放）", () => {
    render(
      <FileViewControls
        path="/ws/a.html"
        mode="preview"
        onModeChange={() => undefined}
        onPreviewInBrowserTab={() => undefined}
        systemBrowserButton={false}
      />,
    );
    expect(screen.queryByTestId("file-open-system-browser")).toBeNull();
  });

  it("非 HTML 文件没有系统浏览器快捷按钮", () => {
    renderControls("/ws/a.md", "preview");
    expect(screen.queryByTestId("file-open-system-browser")).toBeNull();
  });

  it("默认视图不常驻文字：只在三段开关右侧留小箭头，悬停提示当前默认值", () => {
    renderControls("/ws/a.md", "preview");
    const caret = screen.getByTestId("file-view-default-menu");
    expect(caret.textContent).toBe("");
    expect(caret.getAttribute("title")).toBeTruthy();
    expect(screen.getByRole("radiogroup")).not.toContainElement(caret);
  });

  it("「默认：并排」选项可用，选中后改默认值", () => {
    renderControls("/ws/a.csv", "preview");
    fireEvent.click(screen.getByTestId("file-view-default-menu"));
    fireEvent.click(screen.getByTestId("file-view-default-split"));
    expect(useFilePreviewModeStore.getState().defaultMode).toBe("split");
  });
});
