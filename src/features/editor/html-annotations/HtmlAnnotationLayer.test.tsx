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

import { HIGHLIGHT_BORDER_PX, HIGHLIGHT_LABEL_GAP_PX } from "./constants";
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

function Harness() {
  const ref = useRef<HTMLIFrameElement | null>(null);
  return (
    <div>
      <iframe ref={ref} data-testid="frame" title="f" />
      <HtmlAnnotationLayer iframeRef={ref} path={FILE} />
    </div>
  );
}

function setup() {
  render(<Harness />);
  const iframe = screen.getByTestId("frame") as HTMLIFrameElement;
  const doc = iframe.contentDocument!;
  doc.body.innerHTML = '<h1 id="title" class="hero big extra">Hello</h1>';
  const h1 = doc.getElementById("title")!;
  h1.getBoundingClientRect = () => rect(10, 20, 200, 40);
  iframe.getBoundingClientRect = () => rect(0, 0, 800, 600);
  doc.elementFromPoint = () => h1;
  return { iframe, h1 };
}

/** 保存要等两帧（隐藏覆盖层再截图），等到反馈提示出现即保存已结束。 */
async function saveAndSettle() {
  fireEvent.click(screen.getByTestId("html-annotation-save"));
  return waitFor(() => screen.getByRole("status"));
}

function enterMode() {
  fireEvent.click(screen.getByTestId("html-annotation-toggle"));
  return screen.getByTestId("html-annotation-overlay");
}

describe("HtmlAnnotationLayer", () => {
  beforeEach(() => {
    captureMock.mockReset().mockResolvedValue("t1/in/html-annot-1.jpg");
    insertMock.mockReset().mockReturnValue(true);
    targetsMock
      .mockReset()
      .mockReturnValue([{ threadId: "t1", title: "a", pane: 1, focused: true }]);
    useHtmlAnnotationStore.setState({ pins: {}, nextId: {} });
  });

  it("悬停显示 tag#id.class · W×H 标签", () => {
    setup();
    const overlay = enterMode();
    fireEvent.pointerMove(overlay, { clientX: 50, clientY: 30 });
    expect(screen.getByTestId("html-annotation-highlight")).toBeInTheDocument();
    expect(screen.getByTestId("html-annotation-highlight-label")).toHaveTextContent(
      "h1#title.hero.big · 200×40",
    );
  });

  it("尺寸标签与高亮框平级，按框坐标定位在框上沿内缘之外", () => {
    setup();
    const overlay = enterMode();
    fireEvent.pointerMove(overlay, { clientX: 50, clientY: 30 });
    const highlight = screen.getByTestId("html-annotation-highlight");
    const label = screen.getByTestId("html-annotation-highlight-label");
    expect(highlight).not.toContainElement(label);
    expect(highlight.style.left).toBe("10px");
    expect(highlight.style.top).toBe("20px");
    expect(highlight.style.borderWidth).toBe(`${HIGHLIGHT_BORDER_PX}px`);
    expect(label.className).toContain("pointer-events-none");
    expect(label.style.left).toBe(`${10 + HIGHLIGHT_BORDER_PX}px`);
    expect(label.style.top).toBe(`${20 + HIGHLIGHT_BORDER_PX}px`);
    expect(label.style.transform).toBe(`translateY(calc(-100% - ${HIGHLIGHT_LABEL_GAP_PX}px))`);
  });

  it("点选 → 评论 → 保存：截图、写入输入框、加编号圆点", async () => {
    setup();
    const overlay = enterMode();
    fireEvent.click(overlay, { clientX: 50, clientY: 30 });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "  改成蓝色  " } });
    expect(await saveAndSettle()).toHaveTextContent("htmlAnnotate.added");
    expect(captureMock).toHaveBeenCalledWith("t1", { x: 10, y: 20, width: 200, height: 40 }, 0);
    const [threadId, content] = insertMock.mock.calls[0];
    expect(threadId).toBe("t1");
    expect(content[0].kind).toBe("htmlAnnotationRef");
    expect(content[0].ref).toMatchObject({
      id: 1,
      file: FILE,
      kind: "element",
      selector: "#title",
      tag: "h1",
      text: "Hello",
      comment: "改成蓝色",
      screenshot: "t1/in/html-annot-1.jpg",
      lines: null,
      approx: false,
    });
    expect(screen.getByTestId("html-annotation-pin")).toHaveTextContent("1");
    expect(screen.queryByTestId("html-annotation-comment")).toBeNull();
  });

  it("截图失败时注释照样加入，提示未带截图", async () => {
    captureMock.mockResolvedValue(null);
    setup();
    fireEvent.click(enterMode(), { clientX: 1, clientY: 1 });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "x" } });
    expect(await saveAndSettle()).toHaveTextContent("htmlAnnotate.shotSkipped");
    expect(insertMock.mock.calls[0][1][0].ref.screenshot).toBeNull();
  });

  it("没有可写入的对话时不截图、不写入", async () => {
    targetsMock.mockReturnValue([]);
    setup();
    fireEvent.click(enterMode(), { clientX: 1, clientY: 1 });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "x" } });
    expect(await saveAndSettle()).toHaveTextContent("htmlAnnotate.noTarget");
    expect(captureMock).not.toHaveBeenCalled();
    expect(insertMock).not.toHaveBeenCalled();
  });

  it("Esc 逐级退出：评论框 → 选中 → 注释模式", () => {
    setup();
    fireEvent.click(enterMode(), { clientX: 1, clientY: 1 });
    expect(screen.getByTestId("html-annotation-comment")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("html-annotation-comment")).toBeNull();
    expect(screen.getByTestId("html-annotation-highlight")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("html-annotation-highlight")).toBeNull();
    expect(screen.getByTestId("html-annotation-overlay")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("html-annotation-overlay")).toBeNull();
  });

  it("滚轮转发给 iframe", () => {
    const { iframe } = setup();
    const scrollBy = vi.fn();
    iframe.contentWindow!.scrollBy = scrollBy as unknown as Window["scrollBy"];
    fireEvent.wheel(enterMode(), { deltaX: 0, deltaY: 120 });
    expect(scrollBy).toHaveBeenCalledWith(0, 120);
  });
});
