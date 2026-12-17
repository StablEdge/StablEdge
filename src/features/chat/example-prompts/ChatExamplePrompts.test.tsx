import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

/** 只拦插件卡的两条命令，其余命令照旧走原实现。 */
const starterList = vi.hoisted(() => ({
  cards: [] as unknown[],
  invoke: vi.fn<(args: unknown) => Promise<unknown>>(),
}));
vi.mock("../../../platform/invoke", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../platform/invoke")>();
  const { CMD } = await import("../../../platform/commands");
  return {
    ...actual,
    invokeCmd: (...args: Parameters<typeof actual.invokeCmd>) => {
      if (args[0] === CMD.PLUGIN_STARTER_CARDS_LIST) return Promise.resolve(starterList.cards);
      if (args[0] === CMD.PLUGIN_STARTER_CARD_INVOKE)
        return starterList.invoke((args as unknown[])[1]);
      return actual.invokeCmd(...args);
    },
  };
});

import type { IssueRecord } from "../../../generated/commands";
import type { Thread } from "../../../entities/chat/coreTypes";
import { CommandError } from "../../../platform/invoke";
import { useChatStore } from "../../../stores/chatStore";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import { agentIntakeItem, intakeListing } from "../../issues/intake/intakeTestFixtures";
import { useIntakeStore } from "../../issues/intake/intakeStore";
import { useIssuesStore } from "../../issues/issuesStore";
import { resetSideAskForTests, useSideAskStore } from "../../side-ask/sideAsk";
import { ChatExamplePrompts } from "./ChatExamplePrompts";
import {
  EXAMPLE_MENU_HIDE_KEY,
  EXAMPLE_MENU_LABEL_KEY,
  EXAMPLE_PROMPTS_TITLE_KEY,
  EXAMPLE_REVEAL_ATTR,
  EXAMPLE_TODO_SLOT_ID,
} from "./constants";
import {
  PREF_KEY_EXAMPLES_HIDDEN,
  PREF_KEY_EXAMPLES_MORE,
  PREF_KEY_EXAMPLES_PLUGINS,
  PREF_KEY_EXAMPLES_SHOW,
  PREF_KEY_EXAMPLES_TODO,
  parseHiddenCards,
  pluginExamplePrefKey,
} from "./examplePrefs";
import { PLUGIN_STARTER_ERROR } from "./pluginCardConstants";
import { pluginCardId } from "./pluginCards";
import { starterCard } from "./pluginCardTestFixtures";
import { resetPluginStarterCardsCache } from "./usePluginStarterCards";
import { presetBodyKey, presetCardId, presetLabelKey, type PresetId } from "./presets";
import { TODO_KEY } from "./todoConstants";

const THREAD = "thread-new";
/** 没有任何数据时出的四条预置。 */
const IDLE_PRESETS: PresetId[] = ["newPpt", "startProject", "morningReminder", "weeklyReport"];

const renderCards = (compact = false, onPick = vi.fn()) =>
  render(<ChatExamplePrompts visible threadId={THREAD} compact={compact} onPick={onPick} />);

/** 让「整理最近的工作」「待办排优先级」两条也出现：一共 6 条，常规档第一排放不下。 */
function seedBusyUser() {
  useChatStore.setState({ threads: [{ id: "a" }, { id: "b" }, { id: "c" }] as Thread[] });
  useIssuesStore.setState({
    issues: [{ status: "running" }, { status: "queued" }, { status: "idle" }] as IssueRecord[],
  });
}

beforeEach(() => {
  starterList.cards = [];
  starterList.invoke.mockReset();
  starterList.invoke.mockResolvedValue({ opens: null, sendPrompt: null });
  resetPluginStarterCardsCache();
  useUiPreferences.setState({ values: {} });
  useChatStore.setState({ threads: [] });
  useIssuesStore.setState({ issues: [] });
});

afterEach(() => {
  resetSideAskForTests();
});

describe("ChatExamplePrompts", () => {
  it("空白新对话显示标题和四条闲时预置，一排放得下时没有模糊", () => {
    renderCards();

    expect(screen.getByText(EXAMPLE_PROMPTS_TITLE_KEY)).toBeTruthy();
    for (const id of IDLE_PRESETS) expect(screen.getByText(presetLabelKey(id))).toBeTruthy();
    expect(screen.queryByTestId("example-rest")).toBeNull();
    expect(screen.queryByTestId("example-more-pill")).toBeNull();
  });

  it("点卡片只把预置的整句话交给 onPick", () => {
    const onPick = vi.fn();
    renderCards(false, onPick);

    fireEvent.click(screen.getByText(presetLabelKey("startProject")));

    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith(presetBodyKey("startProject"));
  });

  it("visible 为 false（已有消息、只读子代理、专注模式）时不渲染", () => {
    render(
      <ChatExamplePrompts visible={false} threadId={THREAD} compact={false} onPick={vi.fn()} />,
    );

    expect(screen.queryByTestId("chat-example-prompts")).toBeNull();
  });

  it("旁问开出的对话不显示", () => {
    useSideAskStore.setState({ threadIds: { [THREAD]: true }, pending: {} });
    renderCards();

    expect(screen.queryByTestId("chat-example-prompts")).toBeNull();
  });

  it("设置里关掉示例卡后不显示", () => {
    useUiPreferences.setState({ values: { [PREF_KEY_EXAMPLES_SHOW]: "0" } });
    renderCards();

    expect(screen.queryByTestId("chat-example-prompts")).toBeNull();
  });

  it("分屏窄栏排两列，常规排四列", () => {
    const { rerender } = renderCards();
    const firstRow = () => screen.getByTestId("example-first-row");
    expect(firstRow().className).toContain("grid-cols-4");

    rerender(<ChatExamplePrompts visible threadId={THREAD} compact onPick={vi.fn()} />);
    expect(firstRow().className).toContain("grid-cols-2");
  });

  it("第一排以下的卡片折叠在模糊下面，点「还有 N 张」展开", () => {
    seedBusyUser();
    renderCards();

    expect(screen.getByTestId("example-first-row").children).toHaveLength(4);
    const rest = screen.getByTestId("example-rest");
    expect(rest.querySelectorAll("[data-example-card]")).toHaveLength(2);
    const wrap = screen.getByTestId("chat-example-prompts");
    expect(wrap.hasAttribute(EXAMPLE_REVEAL_ATTR)).toBe(false);

    fireEvent.click(screen.getByTestId("example-more-pill"));

    expect(wrap.hasAttribute(EXAMPLE_REVEAL_ATTR)).toBe(true);
    expect(screen.queryByTestId("example-more-pill")).toBeNull();
  });

  it("关掉「显示更多示例」只有一排", () => {
    seedBusyUser();
    useUiPreferences.setState({ values: { [PREF_KEY_EXAMPLES_MORE]: "0" } });
    renderCards();

    expect(screen.queryByTestId("example-rest")).toBeNull();
    expect(screen.getByTestId("example-first-row").children).toHaveLength(4);
  });

  it("「⋯ › 隐藏这张」记进偏好，卡片消失、后面的补上来", async () => {
    renderCards();

    fireEvent.click(screen.getAllByRole("button", { name: EXAMPLE_MENU_LABEL_KEY })[0]);
    fireEvent.click(await screen.findByText(EXAMPLE_MENU_HIDE_KEY));

    await waitFor(() => expect(screen.queryByText(presetLabelKey("newPpt"))).toBeNull());
    const hidden = useUiPreferences.getState().values[PREF_KEY_EXAMPLES_HIDDEN];
    expect(parseHiddenCards(hidden)).toEqual(["preset:newPpt"]);
    expect(screen.getByTestId("example-first-row").children).toHaveLength(3);
  });
});

describe("待办卡", () => {
  const seedIntake = (count: number) => {
    const items = Array.from({ length: count }, (_, n) => agentIntakeItem({ id: `agt-${n}` }));
    useIntakeStore.setState({ listing: intakeListing(items) as never });
  };

  afterEach(() => {
    useIntakeStore.setState({ listing: null });
  });

  it("有能交给这个对话的待办时放在第一张；点「稍后」先藏起来、预置补上", async () => {
    seedIntake(1);
    renderCards();

    const firstRow = screen.getByTestId("example-first-row");
    expect(firstRow.children[0]?.getAttribute("data-example-card")).toBe(EXAMPLE_TODO_SLOT_ID);
    expect(screen.queryByText(TODO_KEY.badge)).toBeNull();

    fireEvent.click(screen.getByText(TODO_KEY.later));

    await waitFor(() => expect(screen.queryByText(TODO_KEY.later)).toBeNull());
    expect(firstRow.children[0]?.getAttribute("data-example-card")).not.toBe(EXAMPLE_TODO_SLOT_ID);
  });

  it("多件叠成一摞，点「展开」在第一排后面列出其余的", () => {
    seedIntake(3);
    useUiPreferences.setState({ values: { [PREF_KEY_EXAMPLES_MORE]: "0" } });
    renderCards();

    expect(screen.getByText(TODO_KEY.badge)).toBeTruthy();
    expect(screen.queryByTestId("todo-expanded-row")).toBeNull();

    fireEvent.click(screen.getByText(TODO_KEY.expand));

    const row = screen.getByTestId("todo-expanded-row");
    expect(row.querySelectorAll("[data-todo-card]")).toHaveLength(2);
  });

  it("设置里关掉待办卡就不放", () => {
    seedIntake(1);
    useUiPreferences.setState({ values: { [PREF_KEY_EXAMPLES_TODO]: "0" } });
    renderCards();

    expect(screen.queryByText(TODO_KEY.later)).toBeNull();
  });
});

describe("插件卡", () => {
  const realSendMessage = useChatStore.getState().sendMessage;
  const sendCard = starterCard({
    pluginId: "s",
    pluginName: "发送插件",
    cardId: "go",
    label: "直接发的卡",
    action: "send",
    declaredAction: "send",
    canSend: true,
  });
  const seedPlugins = () => {
    starterList.cards = [
      starterCard({ pluginId: "a", cardId: "1", label: "a 的第一张" }),
      starterCard({ pluginId: "a", cardId: "2", label: "a 的第二张" }),
      starterCard({ pluginId: "b", cardId: "1", label: "b 的第一张", prompt: "b 的正文" }),
    ];
  };

  afterEach(() => {
    useChatStore.setState({ sendMessage: realSendMessage });
  });
  const cardOrder = () =>
    [...screen.getByTestId("example-first-row").children].map((node) =>
      node.getAttribute("data-example-card"),
    );

  it("第一排按宿主给的插件先后轮流取，最后一张留给应用自己的卡", async () => {
    seedPlugins();
    renderCards();

    await screen.findByText("a 的第一张");
    expect(cardOrder().slice(0, 3)).toEqual([
      pluginCardId("a", "1"),
      pluginCardId("b", "1"),
      pluginCardId("a", "2"),
    ]);
    expect(cardOrder()[3]).toBe(presetCardId("newPpt"));
  });

  it("fill 卡点了把正文交给 onPick", async () => {
    seedPlugins();
    const onPick = vi.fn();
    renderCards(false, onPick);

    fireEvent.click(await screen.findByText("b 的第一张"));
    expect(onPick).toHaveBeenCalledWith("b 的正文");
    expect(starterList.invoke).toHaveBeenCalledWith(expect.objectContaining({ cardId: "1" }));
  });

  it("send 卡：把宿主交回的正文当用户消息发出，并记下来自哪个插件", async () => {
    starterList.cards = [sendCard];
    starterList.invoke.mockResolvedValue({ opens: null, sendPrompt: "宿主交回的正文" });
    const sendMessage = vi.fn();
    useChatStore.setState({ sendMessage });
    const onPick = vi.fn();
    renderCards(false, onPick);

    fireEvent.click(await screen.findByText("直接发的卡"));

    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: THREAD,
        content: "宿主交回的正文",
        starterOrigin: { pluginId: "s", pluginName: "发送插件", cardId: "go" },
      }),
    );
    expect(onPick).not.toHaveBeenCalled();
  });

  it("send 卡授权已收回：不发、不填，重拉列表后那张卡消失", async () => {
    starterList.cards = [sendCard];
    starterList.invoke.mockRejectedValue(
      new CommandError({
        code: PLUGIN_STARTER_ERROR.SEND_NOT_GRANTED,
        message: "not granted",
        retryable: false,
      }),
    );
    const sendMessage = vi.fn();
    useChatStore.setState({ sendMessage });
    const onPick = vi.fn();
    renderCards(false, onPick);

    const card = await screen.findByText("直接发的卡");
    starterList.cards = [];
    fireEvent.click(card);

    await waitFor(() => expect(screen.queryByText("直接发的卡")).toBeNull());
    expect(sendMessage).not.toHaveBeenCalled();
    expect(onPick).not.toHaveBeenCalled();
  });

  it("关掉「允许插件提供卡片」或单个插件后不放", async () => {
    seedPlugins();
    useUiPreferences.setState({ values: { [pluginExamplePrefKey("a")]: "0" } });
    const { unmount } = renderCards();

    await screen.findByText("b 的第一张");
    expect(screen.queryByText("a 的第一张")).toBeNull();
    unmount();

    useUiPreferences.setState({ values: { [PREF_KEY_EXAMPLES_PLUGINS]: "0" } });
    renderCards();
    await waitFor(() => expect(screen.queryByText("b 的第一张")).toBeNull());
  });
});
