import { act, fireEvent, render } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import type { DocxBlock, DocxPage, DocxRun } from "../../../../generated/commands";
import { DocxPageRenderer } from "../../ui/DocxPageRenderer";

// 数 DocxFlow 渲染次数（测量流 + 每页一次）：纸面子树跳过时不增加。
const flowRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock("../../ui/DocxFlow", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../ui/DocxFlow")>();
  return {
    DocxFlow: (props: Parameters<typeof actual.DocxFlow>[0]) => {
      flowRenders.count += 1;
      return actual.DocxFlow(props);
    },
  };
});

type Paragraph = Extract<DocxBlock, { kind: "paragraph" }>;

const RUN = {
  id: "r-1",
  text: "第一段",
  style: { bold: false, italic: false, underline: false, fontFamily: "宋体", sizeHalfPt: 24 },
} as DocxRun;

const BLOCKS: DocxBlock[] = [
  {
    kind: "paragraph",
    id: "p-1",
    text: "第一段",
    runs: [RUN],
    style: { align: "left" },
  } as Paragraph,
];

const PAGE = {
  widthTwips: 11906,
  heightTwips: 16838,
  margin: { topTwips: 1440, rightTwips: 1800, bottomTwips: 1440, leftTwips: 1800 },
  defaultFontFamily: "宋体",
  defaultSizeHalfPt: 24,
} as DocxPage;

const IMAGES: never[] = [];

function Paper({ zoom, onChange }: { zoom: number; onChange: (id: string, text: string) => void }) {
  return (
    <DocxPageRenderer
      embedded
      blocks={BLOCKS}
      images={IMAGES}
      page={PAGE}
      zoom={zoom}
      path="a.docx"
      workspaceRoot={null}
      blockOffset={0}
      // 与编辑器 / 对照台一致：每次渲染都是新的回调。
      onParagraphChange={(id, text) => onChange(id, text)}
    />
  );
}

describe("DocxPageRenderer 纸面子树", () => {
  beforeAll(() => {
    // jsdom 没有布局：分页量到的都是 0（一页放下）。
    const empty = () => [] as unknown as DOMRectList;
    const zero = () => new DOMRect(0, 0, 0, 0);
    Object.assign(Range.prototype, { getClientRects: empty, getBoundingClientRect: zero });
  });

  it("父组件重渲染、只有回调换了身份时纸面整棵跳过；缩放变了才重渲染", () => {
    const onChange = vi.fn();
    const view = render(<Paper zoom={1} onChange={onChange} />);
    const settled = flowRenders.count;
    expect(settled).toBeGreaterThan(0);
    view.rerender(<Paper zoom={1} onChange={vi.fn()} />);
    expect(flowRenders.count).toBe(settled);
    view.rerender(<Paper zoom={1.25} onChange={onChange} />);
    expect(flowRenders.count).toBeGreaterThan(settled);
  });

  it("编辑回写走最新一次渲染传入的回调", () => {
    const first = vi.fn();
    const latest = vi.fn();
    const view = render(<Paper zoom={1} onChange={first} />);
    view.rerender(<Paper zoom={1} onChange={latest} />);
    const p = view.container.querySelector<HTMLElement>("[data-docx-page] p[data-docx-block-id]")!;
    act(() => {
      fireEvent.doubleClick(p);
    });
    const editing = view.container.querySelector<HTMLElement>(
      "[data-docx-page] p[contenteditable='true']",
    )!;
    expect(editing).not.toBeNull();
    act(() => {
      fireEvent.blur(editing);
    });
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledWith("p-1", "第一段");
  });

  // U-12：flex 居中的页面列表比滚动栏宽时，左侧溢出滚不到；容器要随页面变宽（w-max），窄页仍居中。
  it("独立渲染时页面列表容器随页面变宽，不把左侧挤出滚动区", () => {
    const view = render(
      <DocxPageRenderer
        blocks={BLOCKS}
        images={IMAGES}
        page={PAGE}
        zoom={1}
        path="a.docx"
        workspaceRoot={null}
        blockOffset={0}
        onParagraphChange={vi.fn()}
      />,
    );
    const scroller = view.container.firstElementChild;
    const list = scroller?.firstElementChild;
    expect(scroller?.className).toContain("overflow-auto");
    expect(list?.querySelector("[data-docx-page]")).not.toBeNull();
    expect(list?.className).toMatch(/\bw-max\b.*\bmin-w-full\b/);
  });
});
