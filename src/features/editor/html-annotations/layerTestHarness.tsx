/**
 * 注释层单测的共用夹具：带 iframe 的挂载、可测的矩形、登记一个「对话输入框」根节点。
 * 各测试文件自己 vi.mock captureShot / composerInsert / composerTargets / react-i18next。
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { composerNodes } from "../../chat/composerContent";
import { registerComposerRoot } from "../../chat/composerRoots";
import { HtmlAnnotationLayer, type HtmlAnnotationLayerProps } from "./HtmlAnnotationLayer";
import type { HtmlAnnotation } from "./htmlAnnotationReference";
import { sampleAnnotation } from "./htmlAnnotationTestFixtures";

export const LAYER_FILE = "D:/proj/page.html";
export const LAYER_THREAD = "t1";

export function rect(left: number, top: number, width: number, height: number): DOMRect {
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

export interface LayerSetup {
  /** 预览容器：iframe 与注释层都在里面。 */
  preview: HTMLElement;
  iframe: HTMLIFrameElement;
  doc: Document;
  unmount: () => void;
}

/** 注释层除 iframeRef / path 外的可选 props（源文本、dirty 等）。 */
export type LayerExtraProps = Omit<HtmlAnnotationLayerProps, "iframeRef" | "path">;

/** 挂载注释层，iframe 里放一个 `#title` 和一个 `#other`，命中默认落在 `#title`。 */
export function mountLayer(extra: LayerExtraProps = {}): LayerSetup {
  const preview = document.createElement("div");
  preview.setAttribute("data-testid", "preview");
  const iframe = document.createElement("iframe");
  iframe.setAttribute("data-testid", "frame");
  preview.appendChild(iframe);
  document.body.appendChild(preview);
  const host = document.createElement("div");
  preview.appendChild(host);
  const { unmount } = render(
    <HtmlAnnotationLayer iframeRef={{ current: iframe }} path={LAYER_FILE} {...extra} />,
    {
      container: host,
    },
  );
  const doc = iframe.contentDocument!;
  doc.body.innerHTML = '<h1 id="title">Hello</h1><p id="other">World</p>';
  doc.getElementById("title")!.getBoundingClientRect = () => rect(10, 20, 200, 40);
  doc.getElementById("other")!.getBoundingClientRect = () => rect(10, 100, 200, 40);
  iframe.getBoundingClientRect = () => rect(0, 0, 800, 600);
  const title = doc.getElementById("title");
  doc.elementFromPoint = () => title;
  return {
    preview,
    iframe,
    doc,
    unmount: () => {
      unmount();
      preview.remove();
    },
  };
}

/** 让下一次命中落到 `id` 对应的元素。 */
export function hitElement(doc: Document, id: string): void {
  const target = doc.getElementById(id);
  doc.elementFromPoint = () => target;
}

export function enterMode(): HTMLElement {
  fireEvent.click(screen.getByTestId("html-annotation-toggle"));
  return screen.getByTestId("html-annotation-overlay");
}

/** 点选 → 写评论 → 保存，返回反馈提示。 */
export async function annotate(overlay: HTMLElement, comment = "x"): Promise<HTMLElement> {
  fireEvent.click(overlay, { clientX: 1, clientY: 1 });
  fireEvent.change(screen.getByRole("textbox"), { target: { value: comment } });
  fireEvent.click(screen.getByTestId("html-annotation-save"));
  return waitFor(() => screen.getByRole("status"));
}

export interface FakeComposer {
  root: HTMLDivElement;
  /** 往输入框追加注释 chip（与真实写入同一工厂）。 */
  add: (annotation: HtmlAnnotation) => void;
  dispose: () => void;
}

/** 登记一个假的对话输入框，预置若干条注释 chip。 */
export function fakeComposer(
  threadId: string,
  preset: Partial<HtmlAnnotation>[] = [],
): FakeComposer {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const unregister = registerComposerRoot(threadId, () => root);
  const add = (annotation: HtmlAnnotation) =>
    root.append(...composerNodes([{ kind: "htmlAnnotationRef", ref: annotation }]));
  preset.forEach((overrides, index) =>
    add(sampleAnnotation({ id: index + 1, file: LAYER_FILE, ...overrides })),
  );
  return {
    root,
    add,
    dispose: () => {
      unregister();
      root.remove();
    },
  };
}
