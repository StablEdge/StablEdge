import { render, screen } from "@testing-library/react";
import type { TFunction } from "i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RenderPart } from "../../../components/Chat/MessageRenderBlocks";
import { resetPathKindCacheForTest } from "../../../components/Chat/pathKind";
import { __resetSiteFaviconCacheForTests } from "../../../components/Chat/siteFavicon";
import { renderAssistantParts, type AssistantPartContext } from "./assistantPartNodes";

const invokeCmd = vi.hoisted(() => vi.fn());

vi.mock("katex/dist/katex.min.css", () => ({}));
// 与 AssistantTurnBody.fold.test 相同：其它卡片与本用例无关，且会拖进编辑器依赖链。
vi.mock("../../../components/Chat/chatCards", () => ({
  TodoListCard: () => null,
  AskQuestionCard: () => null,
  ToolPermissionCard: () => null,
  ToolCallBlock: () => null,
  WorkerGroupCard: () => null,
  CompactStatusCard: () => null,
  CompactDoneCard: () => null,
  RecoverableModelFailureCard: () => null,
}));
vi.mock("../../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../../stores/browserTabManager", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../stores/browserTabManager")>()),
  fetchBrowserFavicon: vi.fn(async () => null),
}));
vi.mock("../../chat-peek/openFromChat", () => ({
  openChatUrl: vi.fn(() => Promise.resolve()),
  openChatUrlInEditor: vi.fn(),
  openChatFile: vi.fn(() => Promise.resolve()),
  wantsDirectOpen: () => false,
}));

const EXISTING: Record<string, boolean> = { "D:\\产物\\总结.md": true };

const ctx: AssistantPartContext = {
  turnId: "turn-summary",
  t: ((key: string) => key) as unknown as TFunction<"chat">,
  isStreaming: false,
  lastPartSeqNo: 1,
  lastTextSeqNo: null,
  hidePinnedPlan: false,
  dockedTodoSeqNo: null,
  selectedModelKey: "",
  absorbNarration: true,
  enterAfterSeqNo: Infinity,
};

function renderSummary(content: string) {
  const part = { type: "harness_summary", seqNo: 1, content } as RenderPart;
  return render(<>{renderAssistantParts([part], ctx)}</>);
}

beforeEach(() => {
  resetPathKindCacheForTest();
  __resetSiteFaviconCacheForTests();
  invokeCmd.mockReset();
  invokeCmd.mockImplementation(async (cmd: string, args: { path: string }) => {
    if (cmd !== "fs_stat") return null;
    if (!(args.path in EXISTING)) throw new Error("not found");
    return { size: 1, is_file: EXISTING[args.path] };
  });
});

describe("任务总结卡片的链接识别与对话正文一致", () => {
  it("中文紧跟的网址 href 不带后面的字", () => {
    const { container } = renderSummary("部署完成，访问http://x.com/a获取详情。");
    const links = screen.getAllByTestId("chat-web-link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["http://x.com/a"]);
    expect(container.textContent).toContain("获取详情");
  });

  it("裸盘符路径经 stat 后渲染成路径链接", async () => {
    renderSummary("结果已写到 D:\\产物\\总结.md。");
    const link = await screen.findByTestId("chat-path-link");
    expect(link).toHaveTextContent("D:\\产物\\总结.md");
    expect(invokeCmd).toHaveBeenCalledWith("fs_stat", { path: "D:\\产物\\总结.md" });
  });
});
