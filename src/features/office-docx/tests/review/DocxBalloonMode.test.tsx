import type { ReactElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { DocxBlock } from "../../../../generated/commands";
import { DOCX_REVIEW_VIEW, type DocxReviewView } from "../../constants";
import { DocxMarkupConnectors } from "../../ui/review/DocxMarkupConnectors";
import { DocxReviewProvider } from "../../ui/review/DocxReviewProvider";
import { DocxRevisionBalloonCard } from "../../ui/review/DocxRevisionBalloonCard";
import { DOCX_BALLOON_KIND, type DocxRevisionBalloon } from "../../ui/review/docxRevisionBalloons";
import { paragraph, paragraphElement, rev, run } from "../__fixtures__/docxReviewFixtures";

vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t, i18n: { language: "zh-CN" } }) };
});

const REVISIONS = [{ key: "rev1", kind: "del" as const, id: "1" }];

/** 气泡模式的 Provider（balloons 开）。 */
function renderBalloonMode(
  blocks: DocxBlock[],
  ui: ReactElement,
  view: DocxReviewView = DOCX_REVIEW_VIEW.MARKUP,
) {
  return render(
    <DocxReviewProvider model={{ blocks, revisions: REVISIONS }} view={view} balloons>
      {ui}
    </DocxReviewProvider>,
  );
}

const deleted = paragraph("p1", [
  run("r0", "甲"),
  run("r1", "", { revision: rev("del"), deletedText: "旧" }),
  run("r2", "乙"),
]);

describe("气泡模式的正文", () => {
  it("被删文字不进行内，原位置留一个零宽定位点（算这一行有改动）", () => {
    const view = renderBalloonMode([deleted], paragraphElement(deleted));
    const anchor = view.container.querySelector<HTMLElement>("[data-docx-balloon-anchor]")!;

    expect(view.container).not.toHaveTextContent("旧");
    expect(view.container).toHaveTextContent("甲乙");
    expect(anchor).toHaveAttribute("data-docx-balloon-anchor", "rb0");
    expect(anchor).toHaveAttribute("data-docx-deleted");
    expect(anchor).toHaveAttribute("contenteditable", "false");
    expect(anchor).toBeEmptyDOMElement();
  });

  it("不开气泡模式、或不在带标记视图：没有定位点", () => {
    const inline = render(
      <DocxReviewProvider
        model={{ blocks: [deleted], revisions: REVISIONS }}
        view={DOCX_REVIEW_VIEW.MARKUP}
      >
        {paragraphElement(deleted)}
      </DocxReviewProvider>,
    );
    expect(inline.container.querySelector("[data-docx-balloon-anchor]")).toBeNull();
    expect(inline.container).toHaveTextContent("旧");
    inline.unmount();

    for (const reviewView of [DOCX_REVIEW_VIEW.FINAL, DOCX_REVIEW_VIEW.ORIGINAL]) {
      const view = renderBalloonMode([deleted], paragraphElement(deleted), reviewView);
      expect(view.container.querySelector("[data-docx-balloon-anchor]")).toBeNull();
      view.unmount();
    }
  });

  it("文字全删的空段：定位点补在占位符前面", () => {
    const empty = paragraph("p1", [run("r0", "", { revision: rev("del"), deletedText: "全删" })]);
    const view = renderBalloonMode([empty], paragraphElement(empty));

    expect(view.container.querySelector("[data-docx-balloon-anchor]")).toHaveAttribute(
      "data-docx-balloon-anchor",
      "rb0",
    );
    expect(view.container).not.toHaveTextContent("全删");
  });

  it("被删的段落标记不画 ¶", () => {
    const marked = paragraph("p1", [run("r0", "甲")], { markRevision: rev("del") });
    const next = paragraph("p2", [run("r0", "乙")]);
    const view = renderBalloonMode([marked, next], paragraphElement(marked));

    expect(view.container.querySelector("[data-docx-review-mark]")).toBeNull();
  });
});

function balloon(extra: Partial<DocxRevisionBalloon> = {}): DocxRevisionBalloon {
  return {
    id: "rb0",
    kind: DOCX_BALLOON_KIND.DELETION,
    author: "张三",
    text: "旧",
    properties: [],
    revisionId: "del-1",
    paragraphId: "p1",
    ...extra,
  };
}

function renderCard(item: DocxRevisionBalloon) {
  return renderBalloonMode(
    [],
    <DocxRevisionBalloonCard balloon={item} top={10} left={12} cardRef={() => {}} />,
  );
}

describe("DocxRevisionBalloonCard", () => {
  it("被删文字的气泡带着修订 id 和所属段落（点它弹接受 / 拒绝）", () => {
    const view = renderCard(balloon());
    const card = view.container.querySelector<HTMLElement>("[data-docx-revision-balloon]")!;

    expect(card).toHaveAttribute("data-docx-revision", "del");
    expect(card).toHaveAttribute("data-docx-revision-id", "del-1");
    expect(card).toHaveAttribute("data-docx-revision-paragraph", "p1");
    expect(card).toHaveTextContent("office.docx.review.revisionDel");
    expect(card).toHaveTextContent("旧");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("只删段落标记、格式修订的气泡不能点", () => {
    const mark = renderCard(balloon({ text: "", revisionId: null, paragraphId: null }));
    const markCard = mark.container.querySelector("[data-docx-revision-balloon]")!;
    expect(markCard).not.toHaveAttribute("data-docx-revision-id");
    expect(markCard).toHaveTextContent("office.docx.review.paragraphMark");
    mark.unmount();

    const format = renderCard(
      balloon({
        kind: DOCX_BALLOON_KIND.FORMAT,
        text: "",
        revisionId: null,
        paragraphId: null,
        properties: ["office.docx.review.formatProperty.bold"],
      }),
    );
    const formatCard = format.container.querySelector("[data-docx-revision-balloon]")!;
    expect(formatCard).not.toHaveAttribute("data-docx-revision");
    expect(formatCard).toHaveTextContent("office.docx.review.formatChange");
    expect(formatCard).toHaveTextContent("office.docx.review.formatProperty.bold");
  });

  it("格式修订改了几项：属性名之间有分隔（zh-CN 是顿号）", () => {
    const view = renderCard(
      balloon({
        kind: DOCX_BALLOON_KIND.FORMAT,
        text: "",
        revisionId: null,
        paragraphId: null,
        properties: [
          "office.docx.review.formatProperty.bold",
          "office.docx.review.formatProperty.italic",
          "office.docx.review.formatProperty.size",
        ],
      }),
    );
    const body = view.container.querySelector("[data-docx-revision-balloon] p")!;
    expect(body).toHaveTextContent(
      "office.docx.review.formatProperty.bold、office.docx.review.formatProperty.italic、office.docx.review.formatProperty.size",
    );
  });

  it("原文很长时先收起，点「展开」看全文", () => {
    const view = renderCard(balloon({ text: "长".repeat(200) }));
    const body = view.container.querySelector("[data-docx-revision-balloon] p")!;
    const toggle = screen.getByRole("button", { name: "office.docx.review.expand" });

    expect(body).toHaveClass("line-clamp-6");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(body).not.toHaveClass("line-clamp-6");
    expect(screen.getByRole("button", { name: "office.docx.review.collapse" })).toBeVisible();
  });

  it("原文只作为纯文本渲染", () => {
    const view = renderCard(balloon({ text: '<img src=x onerror="alert(1)"><script>1</script>' }));
    expect(view.container.querySelector("img, script")).toBeNull();
    expect(view.container.textContent).toContain("<script>1</script>");
  });
});

describe("DocxMarkupConnectors", () => {
  it("每个气泡一条折线：起点 → 版心右边 → 气泡左缘", () => {
    const view = render(
      <DocxMarkupConnectors
        connectors={[{ id: "rb0", color: "#123456", fromX: 100, fromY: 50, bubbleTop: 80 }]}
        turnX={500}
        endX={612}
        height={800}
      />,
    );
    const line = view.container.querySelector('[data-docx-markup-connector="rb0"]')!;
    const points = line.getAttribute("points")!.split(" ");

    expect(points).toHaveLength(3);
    expect(points[0]).toBe("100,50");
    expect(points[1]).toBe("500,50");
    expect(points[2].startsWith("612,")).toBe(true);
    expect(line).toHaveAttribute("stroke", "#123456");
  });

  it("没有连线时不渲染", () => {
    const view = render(<DocxMarkupConnectors connectors={[]} turnX={500} endX={612} height={8} />);
    expect(view.container.querySelector("[data-docx-markup-connectors]")).toBeNull();
  });
});
