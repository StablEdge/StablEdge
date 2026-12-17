import type { IntakeItem, IntakeListing, IntakeSettingsView } from "../../../generated/commands";
import { isNotifyQuiet } from "./notifyQuiet";

export function intakeItem(overrides: Partial<IntakeItem> = {}): IntakeItem {
  return {
    id: "in-1",
    source: "github",
    link: "https://github.com/acme/app/issues/12#issuecomment-1",
    externalThreadId: "github:acme/app#12",
    actor: "octocat",
    actorDisplay: null,
    actorIsBot: false,
    directed: true,
    strength: "inferred",
    title: "登录页白屏",
    text: "@me 帮忙看下登录页白屏",
    note: null,
    type: null,
    state: "pending",
    judgeState: "done",
    judgeErrorCode: null,
    suggestion: "accept",
    suggestedTitle: "修复登录页白屏",
    suggestedScope: "前端登录页",
    evidence: [{ rule: "has_goal", quote: "登录页白屏" }],
    rules: [{ rule: "has_goal", pass: true }],
    wouldAccept: true,
    capTier: "commit",
    issueId: null,
    decidedBy: null,
    decisionReason: null,
    decidedAt: null,
    replyState: null,
    replyAttempts: 0,
    replyEffectId: null,
    createdAt: 1_000,
    updatedAt: 1_000,
    agent: null,
    handoffAllowed: true,
    ...overrides,
  };
}

/** Agent 来源的待办：来源对话 `t-origin`，建议派给已有对话 `t-peer`。 */
export function agentIntakeItem(overrides: Partial<IntakeItem> = {}): IntakeItem {
  return intakeItem({
    id: "agt-1",
    source: "agent",
    link: "t-origin",
    externalThreadId: "agent:t-origin",
    actor: "t-origin",
    title: "补登录页单测",
    text: "登录失败分支没覆盖",
    suggestedTitle: null,
    suggestedScope: null,
    evidence: [],
    rules: [],
    wouldAccept: false,
    handoffAllowed: false,
    agent: {
      originThreadId: "t-origin",
      originWorkspaceUuid: "ws-1",
      description: "登录失败分支没覆盖",
      acceptance: "单测通过",
      priority: 2,
      dueAt: null,
      assignee: "existingThread",
      assigneeThreadId: "t-peer",
      reviewerKind: "human",
      reviewerThreadId: null,
      syncRoutes: [],
    },
    ...overrides,
  });
}

/** Q332 字段等 codegen 后才进生成类型；夹具先按可选字段带上。 */
type ListingWithQuiet = IntakeListing & { quietPendingCount?: number };

export function intakeListing(items: IntakeItem[], overrides: Partial<ListingWithQuiet> = {}) {
  const pending = items.filter((item) => item.state === "pending");
  return {
    items,
    pendingCount: pending.length,
    quietPendingCount: pending.filter((item) => isNotifyQuiet(item)).length,
    mode: "observe",
    lastPollAt: null,
    lastPollError: null,
    ...overrides,
  } satisfies ListingWithQuiet;
}

/** 被折叠的外部单（Q332）：external 发起人、不在提醒名单。 */
export function quietIntakeItem(overrides: Partial<IntakeItem> = {}): IntakeItem {
  return intakeItem({
    id: "in-quiet",
    actor: "stranger",
    ...({ actorTrust: "external", notifyQuiet: true } as Partial<IntakeItem>),
    ...overrides,
  });
}

export function intakeView(overrides: Partial<IntakeSettingsView> = {}): IntakeSettingsView {
  return {
    settings: {
      mode: "observe",
      allowlist: ["github:octocat"],
      bots: [],
      github: { enabled: true, login: "me-login", repos: ["acme/app"] },
      feishu: { enabled: false, selfOpenId: "", chatIds: [], accountId: "" },
      // 团队指派开关已删（S3）：`team` 是可选字段，前端不再发，夹具也不带。
    },
    teamEdition: false,
    githubWritebackCredential: { kind: "forge", login: "me-login", forgeTokenMissing: false },
    ...overrides,
  };
}
