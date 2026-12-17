import { describe, expect, it } from "vitest";
import type { IssueLink, IssueRecord } from "../../../generated/commands";
import type { AssigneeValue } from "../assigneeValue";
import { issueRecord } from "../issueTestFixtures";
import {
  activeWorkspaceOf,
  colleagueLeftOf,
  currentWorkspaceOf,
  draftComplete,
  initialDraft,
  issueContextThreadIds,
  kindOfValue,
  modelNameOf,
  newThreadTarget,
  panelKinds,
  threadWorkspaceName,
  valueOfDraft,
  type PanelDraft,
} from "./assigneePanelLogic";

const SELF: AssigneeValue = {
  assignee: "self",
  assigneeThread: "",
  reviewer: "human",
  reviewerThread: "",
};
const BOB = { userUuid: "u-bob", display: "Bob" };
const WORKSPACES = [
  { uuid: "ws-desk", name: "桌面端" },
  { uuid: "ws-site", name: "官网" },
];
const THREADS = [
  { id: "t-desk", workspaceUuid: "ws-desk" },
  { id: "t-gone", workspaceUuid: "ws-deleted" },
  { id: "t-loose", workspaceUuid: null },
];
const ALL_KINDS = ["self", "newThread", "existingThread", "colleague"] as const;

function draft(overrides: Partial<PanelDraft>): PanelDraft {
  return {
    kind: "self",
    threadId: "",
    colleague: null,
    workspaceUuid: "",
    modelKey: "",
    ...overrides,
  };
}

function link(kind: string, value: string, deleted = false): IssueLink {
  return { kind, value, deleted } as unknown as IssueLink;
}

function sentIssue(reasonCode: string | null, role = "assigner"): IssueRecord {
  return {
    ...issueRecord({ id: "sent" }),
    assigneeKind: "colleague",
    colleague: { shareUuid: "s-1", role, reasonCode },
  } as unknown as IssueRecord;
}

describe("panelKinds / kindOfValue", () => {
  it("按面板顺序给出调用方分组里的类别，同事另看总开关", () => {
    expect(panelKinds(["agent", "self", "colleague"], true)).toEqual(ALL_KINDS);
    expect(panelKinds(["agent", "self", "colleague"], false)).toEqual([
      "self",
      "newThread",
      "existingThread",
    ]);
    expect(panelKinds(["colleague"], true)).toEqual(["colleague"]);
  });

  it("当前值的类别：选了同事就是同事", () => {
    expect(kindOfValue(SELF)).toBe("self");
    expect(kindOfValue({ ...SELF, assignee: "newThread" })).toBe("newThread");
    expect(kindOfValue({ ...SELF, colleague: BOB })).toBe("colleague");
  });
});

describe("initialDraft", () => {
  it("类别按 initialKind → 当前值 → 第一个类别", () => {
    const preferNew = { workspaceUuid: null, initialKind: "newThread" as const };
    const plain = { workspaceUuid: null };
    expect(initialDraft(SELF, ALL_KINDS, preferNew).kind).toBe("newThread");
    expect(initialDraft(SELF, ALL_KINDS, plain).kind).toBe("self");
    expect(initialDraft(SELF, ["colleague"], plain).kind).toBe("colleague");
    // initialKind 不在面板里（如只派同事）时不用它。
    expect(initialDraft(SELF, ["colleague"], preferNew).kind).toBe("colleague");
  });

  it("从当前值带出对话、同事、工作区与模型；没选过工作区时用当前工作区", () => {
    const existing = { ...SELF, assignee: "existingThread" as const, assigneeThread: "t-desk" };
    expect(initialDraft(existing, ALL_KINDS, { workspaceUuid: "ws-desk" })).toEqual(
      draft({ kind: "existingThread", threadId: "t-desk", workspaceUuid: "ws-desk" }),
    );
    const placed = { ...SELF, assignee: "newThread" as const, workspaceUuid: null, modelKey: "m" };
    expect(initialDraft(placed, ALL_KINDS, { workspaceUuid: "ws-desk" })).toMatchObject({
      workspaceUuid: "",
      modelKey: "m",
    });
    expect(initialDraft({ ...SELF, colleague: BOB }, ALL_KINDS, { workspaceUuid: null })).toEqual(
      draft({ kind: "colleague", colleague: BOB }),
    );
  });

  it("负责的同事已离开企业：仍停在「同事」，但不预选他", () => {
    const value = { ...SELF, colleague: BOB };
    expect(initialDraft(value, ALL_KINDS, { workspaceUuid: null, colleagueLeft: true })).toEqual(
      draft({ kind: "colleague" }),
    );
  });
});

describe("draftComplete / valueOfDraft", () => {
  it("已有对话要选了对话、同事要选了人才能确定", () => {
    expect(draftComplete(draft({}))).toBe(true);
    expect(draftComplete(draft({ kind: "newThread" }))).toBe(true);
    expect(draftComplete(draft({ kind: "existingThread" }))).toBe(false);
    expect(draftComplete(draft({ kind: "existingThread", threadId: "t-desk" }))).toBe(true);
    expect(draftComplete(draft({ kind: "colleague" }))).toBe(false);
    expect(draftComplete(draft({ kind: "colleague", colleague: BOB }))).toBe(true);
  });

  it("新对话带工作区与模型，空串换成 null", () => {
    expect(
      valueOfDraft(SELF, draft({ kind: "newThread", workspaceUuid: "ws-site", modelKey: "m" })),
    ).toMatchObject({ assignee: "newThread", workspaceUuid: "ws-site", modelKey: "m" });
    expect(valueOfDraft(SELF, draft({ kind: "newThread" }))).toMatchObject({
      workspaceUuid: null,
      modelKey: null,
    });
  });

  it("其余类别去掉工作区与模型", () => {
    const placed = { ...SELF, assignee: "newThread" as const, workspaceUuid: "ws", modelKey: "m" };
    const existing = valueOfDraft(placed, draft({ kind: "existingThread", threadId: "t-desk" }));
    expect(existing).toMatchObject({ assignee: "existingThread", assigneeThread: "t-desk" });
    expect(existing).not.toHaveProperty("workspaceUuid");
    expect(existing).not.toHaveProperty("modelKey");
    const self = valueOfDraft(placed, draft({}));
    expect(self.assignee).toBe("self");
    expect(self).not.toHaveProperty("workspaceUuid");
  });

  it("选同事时验收人固定本人；选已有对话撞上验收对话时清掉验收对话", () => {
    const agentReview = { ...SELF, reviewer: "agent" as const, reviewerThread: "t-desk" };
    expect(valueOfDraft(agentReview, draft({ kind: "colleague", colleague: BOB }))).toMatchObject({
      colleague: BOB,
      reviewer: "human",
    });
    const picked = valueOfDraft(agentReview, draft({ kind: "existingThread", threadId: "t-desk" }));
    expect(picked.reviewerThread).not.toBe("t-desk");
  });
});

describe("当前工作区与「工作区 · 模型」查找", () => {
  it("任务相关对话里第一个落在已登记工作区的，其次窗口当前项目", () => {
    expect(currentWorkspaceOf(["t-gone", "t-desk"], THREADS, WORKSPACES, "ws-site")).toBe(
      "ws-desk",
    );
    expect(currentWorkspaceOf(["t-loose"], THREADS, WORKSPACES, "ws-site")).toBe("ws-site");
    expect(currentWorkspaceOf([], THREADS, WORKSPACES, "ws-deleted")).toBeNull();
    expect(currentWorkspaceOf([], THREADS, WORKSPACES, null)).toBeNull();
  });

  it("任务相关对话：执行对话在前，再是没删掉的来源对话，去重", () => {
    const links = [
      link("thread", "t-src"),
      link("thread", "t-old", true),
      link("url", "https://example.com"),
      link("thread", "t-exec"),
    ];
    expect(issueContextThreadIds({ assigneeThreadId: "t-exec" }, links)).toEqual([
      "t-exec",
      "t-src",
    ]);
    expect(issueContextThreadIds({ assigneeThreadId: null }, links)).toEqual(["t-src", "t-exec"]);
  });

  it("对话的工作区名、模型名只认登记过的", () => {
    expect(threadWorkspaceName("t-desk", THREADS, WORKSPACES)).toBe("桌面端");
    expect(threadWorkspaceName("t-gone", THREADS, WORKSPACES)).toBeNull();
    expect(threadWorkspaceName("t-missing", THREADS, WORKSPACES)).toBeNull();
    const models = [
      { key: "m-a", label: "A", displayName: "模型甲" },
      { key: "m-b", label: "B", displayName: "" },
    ];
    expect(modelNameOf(models, "m-a")).toBe("模型甲");
    expect(modelNameOf(models, "m-b")).toBe("B");
    expect(modelNameOf(models, "m-x")).toBeNull();
    expect(modelNameOf(models, "")).toBeNull();
  });

  it("新建任务：面板里选过（含不归入）用选的，没打开过用当前对话所在工作区", () => {
    expect(newThreadTarget({ ...SELF, workspaceUuid: "ws-site" }, "ws-desk")).toBe("ws-site");
    expect(newThreadTarget({ ...SELF, workspaceUuid: null }, "ws-desk")).toBeNull();
    expect(newThreadTarget(SELF, "ws-desk")).toBe("ws-desk");
    expect(activeWorkspaceOf({ threads: THREADS, activeThreadId: "t-desk" })).toBe("ws-desk");
    expect(activeWorkspaceOf({ threads: THREADS, activeThreadId: null })).toBeNull();
  });
});

describe("colleagueLeftOf", () => {
  it("只认我派出、被 UB 以 member_left 收回的任务", () => {
    expect(colleagueLeftOf(sentIssue("member_left"))).toBe(true);
    expect(colleagueLeftOf(sentIssue(null))).toBe(false);
    expect(colleagueLeftOf(sentIssue("assigner_left"))).toBe(false);
    expect(colleagueLeftOf(sentIssue("member_left", "assignee"))).toBe(false);
    expect(colleagueLeftOf(issueRecord())).toBe(false);
  });
});
