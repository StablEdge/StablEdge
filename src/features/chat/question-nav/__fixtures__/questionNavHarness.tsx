/**
 * 问题导航虚拟列表 / 合组用例共用的夹具与 DOM 量取工具（只给测试用）。
 * jsdom 不排版：行高按行型取常量，与 index.css 里钉死的高度一致（navRowLayout.test 校验）。
 */
import { render } from "@testing-library/react";
import { vi } from "vitest";
import { ChatQuestionNav } from "../../../../components/Chat/ChatQuestionNav";
import type { UserQuestionAnchor } from "../../../../components/Chat/useQuestionNav";
import { NAV_PADDING_BLOCK, NAV_ROW_GAP } from "../navPlacement";
import { NAV_GROUP_TEST_ID, NAV_ROW_HEIGHT, NAV_SPACER_TEST_ID } from "../navVirtualConstants";

export const NAV_CLIENT_HEIGHT = 400;
export const SWITCH_TEST_ID = "question-nav-model-switch";
export const ITEM_TEST_ID = "question-nav-item";

export const TEST_DICT: Record<string, string> = {
  "peer.untitled": "未命名对话",
  "questionNav.peerChip": "↘ 来信 · {{name}}",
  "questionNav.peerTip": "来信 · {{name}} · {{time}}",
  "questionNav.peerTipNoTime": "来信 · {{name}}",
  "questionNav.subagentChipGeneric": "◆ 子代理结论",
  "questionNav.subagentGeneric": "子代理结论",
  "questionNav.subagentTipNoTime": "子代理 · {{name}}",
  "questionNav.menu.jump": "跳到这一轮",
  "questionNav.groupPeer": "↘ 来信 ×{{n}}",
  "questionNav.groupSubagent": "◆ 子代理结论 ×{{n}}",
  "questionNav.groupMixed": "↘ 外来消息 ×{{n}}",
  "questionNav.groupExpandTip": "连续 {{n}} 条外来消息，点击展开",
  "questionNav.groupCollapseTip": "连续 {{n}} 条外来消息，点击收起",
  "modelSwitch.label": "{{from}} → {{to}}",
};

export function translate(key: string, vars?: Record<string, string | number>): string {
  return (TEST_DICT[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, name: string) =>
    String(vars?.[name] ?? ""),
  );
}

export const plainQ = (idx: number, modelKey?: string): UserQuestionAnchor => ({
  turnId: `t${idx}`,
  content: `问题 ${idx}`,
  ...(modelKey ? { modelKey } : {}),
});

export const peerQ = (idx: number, source = "peer", modelKey?: string): UserQuestionAnchor => ({
  turnId: `t${idx}`,
  content: `来信 ${idx}`,
  source,
  ...(source === "peer" ? { peerFromThreadId: "t-ub" } : {}),
  ...(modelKey ? { modelKey } : {}),
});

/**
 * 3000 条：每 100 条里第 10..89 条是连续来信（每三段换成子代理结论），其余是普通问题；
 * 每 500 条换一次模型（5 个分隔行）。`interleaved` 时来信与普通问题交替，不成组。
 */
export function bigFixture(interleaved = false): UserQuestionAnchor[] {
  return Array.from({ length: 3000 }, (_, idx) => {
    const modelKey = `m-${Math.floor(idx / 500)}`;
    const block = Math.floor(idx / 100);
    const letter = interleaved ? idx % 2 === 1 : idx % 100 >= 10 && idx % 100 < 90;
    if (!letter) return plainQ(idx, modelKey);
    return peerQ(idx, block % 3 === 2 ? "subagent" : "peer", modelKey);
  });
}

/** 让导航有可视高度（jsdom 默认 0，未排版时不做 reveal）。 */
export function mockNavClientHeight() {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.classList.contains("sd-questionNav") ? NAV_CLIENT_HEIGHT : 0;
  });
}

export function renderNav(questions: UserQuestionAnchor[], activeIdx: number) {
  const navRef: { current: HTMLDivElement | null } = { current: null };
  const scrollToQuestion = vi.fn();
  const view = (list: UserQuestionAnchor[], idx: number) => (
    <div className="sd-anchorWrap">
      <ChatQuestionNav
        questions={list}
        activeIdx={idx}
        navRef={navRef}
        scrollToQuestion={scrollToQuestion}
        scrollContainerRef={{ current: null }}
      />
    </div>
  );
  const utils = render(view(questions, activeIdx));
  return {
    ...utils,
    nav: navRef.current!,
    scrollToQuestion,
    update: (list: UserQuestionAnchor[], idx: number) => utils.rerender(view(list, idx)),
  };
}

function testId(el: Element): string | null {
  return el.getAttribute("data-testid");
}

/** 一个子元素在导航里占的高度（占位块读 style，行按行型取常量）。 */
export function childHeight(el: Element): number {
  const id = testId(el);
  if (id === NAV_SPACER_TEST_ID) return Number.parseFloat((el as HTMLElement).style.height);
  if (id === SWITCH_TEST_ID) return NAV_ROW_HEIGHT.SWITCH;
  if (id === NAV_GROUP_TEST_ID) return NAV_ROW_HEIGHT.GROUP;
  if (el.hasAttribute("data-source")) return NAV_ROW_HEIGHT.SOURCE;
  return NAV_ROW_HEIGHT.QUESTION;
}

export interface RenderedRow {
  el: HTMLElement;
  top: number;
  bottom: number;
}

/** 实际渲染的行（不含占位）及其在滚动坐标里的上下边；另给出整段内容高度。 */
export function measureNav(nav: HTMLElement): { rows: RenderedRow[]; contentHeight: number } {
  const rows: RenderedRow[] = [];
  let top = NAV_PADDING_BLOCK;
  for (const child of Array.from(nav.children)) {
    const height = childHeight(child);
    if (testId(child) !== NAV_SPACER_TEST_ID) {
      rows.push({ el: child as HTMLElement, top, bottom: top + height });
    }
    top += height + NAV_ROW_GAP;
  }
  return { rows, contentHeight: top - NAV_ROW_GAP + NAV_PADDING_BLOCK };
}

export function labelOf(el: Element): string {
  return el.querySelector(".sd-questionNav-label")?.textContent ?? "";
}

export function activeRows(nav: HTMLElement): HTMLElement[] {
  return Array.from(nav.querySelectorAll<HTMLElement>(".is-active"));
}
