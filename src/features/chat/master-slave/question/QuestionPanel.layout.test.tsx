import { render, screen, within } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import { useChatStore } from "../../../../stores/chatStore";
import type { ThreadLinkGroup } from "../threadLinkApi";
import { useThreadLinkStore } from "../threadLinkStore";
import { QUESTION_DELIVERY_MAX_ATTEMPTS, QUESTION_FILTERS } from "./constants";
import { QuestionPanel } from "./QuestionPanel";
import { useQuestionStore } from "./questionStore";
import { makeMirror, makeQuestion } from "./questionTestFixtures";

vi.mock("./questionApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./questionApi")>();
  return { ...actual, listenQuestionChanged: () => Promise.resolve(() => undefined) };
});
vi.mock("../../../peer-inbox/peerMessages", () => ({
  openPeerThread: vi.fn(() => Promise.resolve()),
}));

/** 抽屉在窄 / 常规两档宽度下的排版。 */
const DRAWER_WIDTHS_PX = [280, 360] as const;
const MASTER = "m";

function linkGroup(): ThreadLinkGroup {
  return {
    master_thread_id: MASTER,
    master_workspace_uuid: null,
    cross_workspace: false,
    slaves: [
      {
        thread_id: "a",
        workspace_uuid: null,
        sort_order: 0,
        created_at_ms: 1,
        cross_workspace: false,
        report_state: "error",
        report_seq: 0,
        report_at_ms: null,
      },
    ],
  };
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  useChatStore.setState({
    threads: [
      { id: "a", title: "很长很长的协作对话标题", createdAt: 1, updatedAt: 1, workspaceUuid: null },
    ],
  });
  useThreadLinkStore.setState({ groups: { [MASTER]: linkGroup() } });
  useQuestionStore.setState({
    byMaster: { [MASTER]: { questions: [], pendingCount: 0, loaded: true } },
    filterByMaster: {},
    notice: null,
    load: vi.fn(() => Promise.resolve()),
  });
});

function renderAt(width: number) {
  return render(
    <div style={{ width }} data-testid="drawer">
      <QuestionPanel masterId={MASTER} />
    </div>,
  );
}

describe.each(DRAWER_WIDTHS_PX)("QuestionPanel 抽屉宽 %ipx", (width) => {
  it("筛选条单行可横滚，每项名称与计数在同一个不折行元素里", () => {
    useQuestionStore.setState({
      byMaster: {
        [MASTER]: { questions: [makeQuestion({ status: "void" })], pendingCount: 0, loaded: true },
      },
    });
    renderAt(width);
    const bar = screen.getByTestId("question-filter-bar");
    expect(bar.className).toContain("overflow-x-auto");
    expect(bar.className).toContain("flex-nowrap");
    expect(bar.className).not.toContain("flex-wrap ");
    const chips = within(bar).getAllByRole("tab");
    expect(chips).toHaveLength(QUESTION_FILTERS.length);
    for (const chip of chips) {
      expect(chip.className).toContain("whitespace-nowrap");
      expect(chip.className).toContain("shrink-0");
      expect(chip.children).toHaveLength(2);
    }
    const pending = within(bar).getByRole("tab", { name: /待回答/ });
    expect(pending).toHaveTextContent("待回答0");
    expect(pending).toHaveAttribute("aria-selected", "true");
    expect(within(bar).getByRole("tab", { name: /已作废/ })).toHaveTextContent("已作废1");
  });

  it("「待回答」「全部」的计数含镜像，其余筛选不含；待处理的确认卡进导航条", () => {
    useQuestionStore.setState({
      byMaster: {
        [MASTER]: {
          questions: [
            makeQuestion({ id: "q" }),
            makeMirror({ id: "mp" }),
            makeMirror({ id: "md", status: "delivered", answer_option: "approved" }),
            makeMirror({
              id: "mv",
              status: "void",
              void_by: "system",
              void_reason: "card_timeout",
            }),
          ],
          pendingCount: 2,
          loaded: true,
        },
      },
    });
    renderAt(width);
    const bar = screen.getByTestId("question-filter-bar");
    expect(within(bar).getByRole("tab", { name: /待回答/ })).toHaveTextContent("待回答2");
    expect(within(bar).getByRole("tab", { name: /全部/ })).toHaveTextContent("全部4");
    expect(within(bar).getByRole("tab", { name: /已回传/ })).toHaveTextContent("已回传0");
    expect(within(bar).getByRole("tab", { name: /已作废/ })).toHaveTextContent("已作废0");
    expect(screen.getByTestId("approval-nav")).toHaveTextContent("1 张卡要在对话里逐条确认");
    expect(screen.getAllByTestId("mirror-row")).toHaveLength(1);
    expect(screen.getAllByTestId("question-card")).toHaveLength(1);
  });

  it("空状态居中，图标与文字上下排列", () => {
    renderAt(width);
    const empty = screen.getByTestId("question-empty");
    expect(empty.className).toContain("flex-col");
    expect(empty.className).toContain("items-center");
    expect(empty.className).toContain("text-center");
    expect(empty).toHaveTextContent("这里还没有问题");
  });

  it("面板不再显示子对话状态和「问题」标题，也没有手动记问题的入口", () => {
    renderAt(width);
    expect(screen.queryByTestId("slave-status-row")).toBeNull();
    expect(screen.queryByText("子对话状态")).toBeNull();
    expect(screen.queryByRole("heading", { name: "问题" })).toBeNull();
    expect(screen.queryByRole("button", { name: "记一个问题" })).toBeNull();
  });

  it("「一起提交」批量条在滚动区外、置顶；没有已填时留一行灰字提示", () => {
    renderAt(width);
    const panel = screen.getByTestId("question-panel");
    const scroll = screen.getByTestId("question-panel-scroll");
    const bar = screen.getByTestId("question-batch-bar");
    expect(panel.firstElementChild).toBe(bar);
    expect(scroll.contains(bar)).toBe(false);
    expect(scroll.className).toContain("overflow-y-auto");
    expect(screen.getByTestId("question-batch-hint")).toHaveTextContent(
      "填好的回答会在这里一起提交",
    );
  });

  it("「回传失败」有数时计数用错误色；当前筛选项用消息行选中底色", () => {
    useQuestionStore.setState({
      byMaster: {
        [MASTER]: {
          questions: [
            makeQuestion({
              status: "answered",
              delivery_attempts: QUESTION_DELIVERY_MAX_ATTEMPTS,
            }),
          ],
          pendingCount: 0,
          loaded: true,
        },
      },
    });
    renderAt(width);
    const bar = screen.getByTestId("question-filter-bar");
    const failed = within(bar).getByRole("tab", { name: /回传失败/ });
    expect(failed.lastElementChild?.className).toContain("text-chat-status-bad");
    const pending = within(bar).getByRole("tab", { name: /待回答/ });
    expect(pending.className).toContain("bg-chat-message-row-selected");
    expect(pending.lastElementChild?.className).toContain("text-fg-subtle");
  });
});
