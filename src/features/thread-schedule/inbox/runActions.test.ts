import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ThreadScheduleRunChangedPayload,
  ThreadScheduleRunDto,
} from "../../../generated/commands";
import { initI18n } from "../../../i18n";
import { THREAD_SWITCH_REASON } from "../../../stores/chatActions/threadSwitchConstants";
import { RUN_STATUS } from "./constants";
import { useScheduleInboxStore } from "./inboxStore";
import { continueInThread, markReadIfDisplayed, openRunThread } from "./runActions";

const chat = vi.hoisted(() => ({ switchThread: vi.fn(), sendMessage: vi.fn() }));
const composer = vi.hoisted(() => ({ queueComposerInsert: vi.fn() }));
const page = vi.hoisted(() => ({ requestChatPage: vi.fn() }));
const displayed = vi.hoisted(() => ({ isThreadDisplayed: vi.fn((_id: string) => false) }));
const api = vi.hoisted(() => ({
  listSchedules: vi.fn(),
  cancelSchedule: vi.fn(),
  listRuns: vi.fn(),
  markRunsRead: vi.fn(async () => 1),
}));

vi.mock("../../../stores/chatStore", () => ({ useChatStore: { getState: () => chat } }));
vi.mock("../../chat/composerInsert", () => composer);
vi.mock("../../../stores/chatPageRequestStore", () => page);
vi.mock("../../desktop-notification/displayedThreadsReport", () => displayed);
vi.mock("../../../platform/threadSchedule", () => api);

const RUN = {
  id: "r1",
  source_thread_id: "t-src",
  exec_thread_id: "t-exec",
  status: RUN_STATUS.NEEDS_ATTENTION,
  attention_reason: ["memory_write"],
  unread: true,
} as unknown as ThreadScheduleRunDto;

function payload(patch: Partial<ThreadScheduleRunChangedPayload> = {}) {
  return {
    run_id: "r1",
    schedule_id: "s1",
    source_thread_id: "t-src",
    exec_thread_id: "t-exec",
    status: RUN_STATUS.SUCCEEDED,
    delayed: false,
    unread: true,
    ...patch,
  };
}

function stubFocus(focused: boolean) {
  vi.stubGlobal("document", { hasFocus: () => focused });
}

describe("runActions", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    vi.clearAllMocks();
    useScheduleInboxStore.getState().reset();
    useScheduleInboxStore.setState({ runs: [RUN], unreadTotal: 1 });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("在本对话继续：切到执行对话、只预填输入框、不发送，并标已读", () => {
    continueInThread(RUN);

    expect(page.requestChatPage).toHaveBeenCalledWith(false);
    expect(chat.switchThread).toHaveBeenCalledWith("t-exec", THREAD_SWITCH_REASON.SCHEDULE_INBOX);
    expect(composer.queueComposerInsert).toHaveBeenCalledOnce();
    const [threadId, text] = composer.queueComposerInsert.mock.calls[0];
    expect(threadId).toBe("t-exec");
    expect(text).toBe("继续刚才定时任务中被拦下的步骤：写长期记忆");
    expect(chat.sendMessage).not.toHaveBeenCalled();
    expect(api.markRunsRead).toHaveBeenCalledWith(["r1"]);
  });

  it("打开记录：没有执行对话时回到来源对话", () => {
    openRunThread({ ...RUN, exec_thread_id: null, unread: false });
    expect(chat.switchThread).toHaveBeenCalledWith("t-src", THREAD_SWITCH_REASON.SCHEDULE_INBOX);
    expect(api.markRunsRead).not.toHaveBeenCalled();
  });

  it("运行结束时对话在前台展示且窗口有焦点：直接已读", () => {
    stubFocus(true);
    displayed.isThreadDisplayed.mockReturnValue(true);

    expect(markReadIfDisplayed(payload())).toBe(true);
    expect(displayed.isThreadDisplayed).toHaveBeenCalledWith("t-exec");
    expect(api.markRunsRead).toHaveBeenCalledWith(["r1"]);
  });

  it("窗口失焦、对话不在前台、或尚未结束：不标已读", () => {
    stubFocus(false);
    displayed.isThreadDisplayed.mockReturnValue(true);
    expect(markReadIfDisplayed(payload())).toBe(false);

    stubFocus(true);
    displayed.isThreadDisplayed.mockReturnValue(false);
    expect(markReadIfDisplayed(payload())).toBe(false);

    displayed.isThreadDisplayed.mockReturnValue(true);
    expect(markReadIfDisplayed(payload({ status: RUN_STATUS.RUNNING }))).toBe(false);
    expect(markReadIfDisplayed(payload({ unread: false }))).toBe(false);
    expect(api.markRunsRead).not.toHaveBeenCalled();
  });
});
