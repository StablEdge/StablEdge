/**
 * 根因 B2 兜底：预览文档仍被替换时（iframe load），选中元素按选择器重新绑定到新文档，
 * 评论文字保存在注释层不丢；新文档里找不到元素就关闭评论框。
 *
 * jsdom 不加载 srcdoc：测试直接改 iframe 文档内容，再 fireEvent.load 模拟替换完成。
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const captureMock = vi.hoisted(() => vi.fn());
const insertMock = vi.hoisted(() => vi.fn());
const targetsMock = vi.hoisted(() => vi.fn());

vi.mock("./captureShot", () => ({ captureAnnotationShot: captureMock }));
vi.mock("../../chat/composerInsert", () => ({ insertIntoComposer: insertMock }));
vi.mock("../../chat/composerTargets", () => ({ useComposerTargets: targetsMock }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { HtmlAnnotationLayer } from "./HtmlAnnotationLayer";
import { useHtmlAnnotationStore } from "./htmlAnnotationStore";

const FILE = "D:/proj/page.html";

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function Harness({ onHold }: { onHold: (held: boolean) => void }) {
  const ref = useRef<HTMLIFrameElement | null>(null);
  return (
    <div>
      <iframe ref={ref} data-testid="frame" title="f" />
      <HtmlAnnotationLayer iframeRef={ref} path={FILE} onHoldRefresh={onHold} />
    </div>
  );
}

/** 往 iframe 文档里放一个 h1，并让命中 / 尺寸可测。 */
function fillDoc(iframe: HTMLIFrameElement, html: string): void {
  const doc = iframe.contentDocument!;
  doc.body.innerHTML = html;
  const h1 = doc.querySelector("h1");
  if (h1) h1.getBoundingClientRect = () => rect(10, 20, 200, 40);
  doc.elementFromPoint = () => h1;
}

function setup() {
  const onHold = vi.fn();
  render(<Harness onHold={onHold} />);
  const iframe = screen.getByTestId("frame") as HTMLIFrameElement;
  iframe.getBoundingClientRect = () => rect(0, 0, 800, 600);
  fillDoc(iframe, '<h1 id="title">Hello</h1>');
  fireEvent.click(screen.getByTestId("html-annotation-toggle"));
  fireEvent.click(screen.getByTestId("html-annotation-overlay"), { clientX: 50, clientY: 30 });
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "改成蓝色" } });
  return { iframe, onHold };
}

describe("HtmlAnnotationLayer · 预览刷新后的重新绑定（B2）", () => {
  beforeEach(() => {
    captureMock.mockReset().mockResolvedValue("t1/in/html-annot-1.jpg");
    insertMock.mockReset().mockReturnValue(true);
    targetsMock
      .mockReset()
      .mockReturnValue([{ threadId: "t1", title: "a", pane: 1, focused: true }]);
    useHtmlAnnotationStore.setState({ pins: {}, nextId: {} });
  });

  it("评论框打开时通知预览暂缓刷新，关闭后解除", () => {
    const { onHold } = setup();
    expect(onHold).toHaveBeenLastCalledWith(true);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onHold).toHaveBeenLastCalledWith(false);
  });

  it("load 后 selected 重新绑定到新文档的元素，评论文字保留", async () => {
    const { iframe } = setup();
    fillDoc(iframe, '<h1 id="title">Hello v2</h1>');
    fireEvent.load(iframe);

    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(box.value).toBe("改成蓝色");
    fireEvent.click(screen.getByTestId("html-annotation-save"));
    await waitFor(() => screen.getByRole("status"));
    expect(insertMock.mock.calls[0][1][0].ref).toMatchObject({
      selector: "#title",
      text: "Hello v2",
      comment: "改成蓝色",
    });
  });

  it("新文档里找不到选中元素：关闭评论框", () => {
    const { iframe } = setup();
    fillDoc(iframe, "<p>gone</p>");
    fireEvent.load(iframe);
    expect(screen.queryByTestId("html-annotation-comment")).toBeNull();
  });
});
