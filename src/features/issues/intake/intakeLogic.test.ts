import { describe, expect, it } from "vitest";
import { draftFromSettings, settingsFromDraft } from "../../settings/tabs/access/issueIntakeDraft";
import {
  acceptPick,
  formatList,
  intakeActions,
  intakeActorLabel,
  intakeHeadline,
  intakeJudgeFailure,
  intakeNote,
  isWebLink,
  parseList,
  pickerFromSuggestion,
  tiersUpTo,
} from "./intakeLogic";
import { agentIntakeItem, intakeItem, intakeView } from "./intakeTestFixtures";

describe("intake logic", () => {
  it("offers tiers up to the cap and never production", () => {
    expect(tiersUpTo("commit")).toEqual(["read_only", "local_edit", "commit"]);
    expect(tiersUpTo("production")).not.toContain("production");
    expect(tiersUpTo("read_only")).toEqual(["read_only"]);
  });

  it("parses one entry per line, trimmed, without blanks or duplicates", () => {
    expect(parseList(" github:a \n\n github:b\ngithub:a\n")).toEqual(["github:a", "github:b"]);
    expect(parseList("")).toEqual([]);
    expect(formatList(["a", "b"])).toBe("a\nb");
  });

  it("only treats https links as openable", () => {
    expect(isWebLink("https://github.com/x")).toBe(true);
    expect(isWebLink("feishu:oc_1/om_2")).toBe(false);
  });

  it("falls back from title to suggested title to text", () => {
    expect(intakeHeadline(intakeItem({ title: "" }))).toBe("修复登录页白屏");
    expect(intakeHeadline(intakeItem({ title: "", suggestedTitle: null }))).toContain("白屏");
  });

  it("strips Feishu @ placeholders only when falling back to the raw text", () => {
    const raw = { title: "", suggestedTitle: null, source: "feishu" as const };
    expect(intakeHeadline(intakeItem({ ...raw, text: "@_user_1 派任务 修登录页" }))).toBe(
      "派任务 修登录页",
    );
    expect(intakeHeadline(intakeItem({ ...raw, text: "@_all @_user_12 看下" }))).toBe("看下");
    expect(intakeHeadline(intakeItem({ ...raw, text: "@_user_1" }))).toBe("@_user_1");
    expect(intakeHeadline(intakeItem({ ...raw, text: "@_user_1x 原样" }))).toBe("@_user_1x 原样");
    const github = intakeItem({ title: "", suggestedTitle: null, text: "@_user_1 kept" });
    expect(intakeHeadline(github)).toBe("@_user_1 kept");
  });

  const t = (key: string, options?: Record<string, string>) =>
    options?.source ? `${key}(${options.source})` : key;

  it("labels the actor by display name, then readable GitHub login", () => {
    const named = intakeItem({ source: "colleague", actor: "u-9f8e7d", actorDisplay: " Alice " });
    expect(intakeActorLabel(named, t)).toBe("Alice");
    expect(intakeActorLabel(intakeItem(), t)).toBe("octocat");
    expect(intakeActorLabel(intakeItem({ actorDisplay: "  " }), t)).toBe("octocat");
  });

  it("falls back to a source label and never shows a raw uuid or open_id", () => {
    const colleague = intakeItem({ source: "colleague", actor: "0f9a6c1e-3a2b-4c5d" });
    expect(intakeActorLabel(colleague, t)).toBe("issues.intake.actorFallback.colleague");
    const feishu = intakeItem({ source: "feishu", actor: "ou_abc123" });
    const label = intakeActorLabel(feishu, t);
    expect(label).toBe("issues.intake.actorFallback.external(issues.intake.source.feishu)");
    expect(label).not.toContain("ou_");
    expect(intakeActorLabel(colleague, t)).not.toContain(colleague.actor);
  });

  it("trims the note and treats blanks as no note", () => {
    expect(intakeNote(intakeItem({ note: " 请今天看 " }))).toBe("请今天看");
    expect(intakeNote(intakeItem({ note: "  " }))).toBeNull();
    expect(intakeNote(intakeItem())).toBeNull();
  });

  it("allows deciding only pending items and retrying only failed replies", () => {
    expect(intakeActions(intakeItem())).toEqual({
      decide: true,
      retryReply: false,
      receipts: false,
    });
    const failed = intakeItem({ state: "rejected", replyState: "failed", replyEffectId: "fx-1" });
    expect(intakeActions(failed)).toEqual({ decide: false, retryReply: true, receipts: true });
    const sent = intakeItem({ state: "rejected", replyState: "sent", replyEffectId: "fx-1" });
    expect(intakeActions(sent).retryReply).toBe(false);
  });

  it("has no judge failure hint unless judging failed", () => {
    expect(intakeJudgeFailure(intakeItem())).toBeNull();
    expect(intakeJudgeFailure(intakeItem({ judgeState: "pending" }))).toBeNull();
  });

  it("maps no-model and expired credentials to their own hints", () => {
    const noModel = {
      ...intakeItem({ judgeState: "failed" }),
      judgeErrorCode: "INTAKE_JUDGE_NO_MODEL",
    };
    expect(intakeJudgeFailure(noModel)).toEqual({
      messageKey: "issues.intake.judgeFailure.noModel",
      canRetry: true,
      settingsLink: "agent.model",
    });
    const creds = {
      ...intakeItem({ judgeState: "failed" }),
      judgeErrorCode: "INTAKE_JUDGE_CREDENTIALS",
    };
    expect(intakeJudgeFailure(creds)).toEqual({
      messageKey: "issues.intake.judgeFailure.credentials",
      canRetry: true,
    });
  });

  it("maps an unreachable model service to its own retryable hint", () => {
    const upstream = {
      ...intakeItem({ judgeState: "failed" }),
      judgeErrorCode: "INTAKE_JUDGE_UPSTREAM",
    };
    expect(intakeJudgeFailure(upstream)).toEqual({
      messageKey: "issues.intake.judgeFailure.upstream",
      canRetry: true,
    });
  });

  it("keeps the generic hint for other codes and only retries pending items", () => {
    const other = {
      ...intakeItem({ judgeState: "failed" }),
      judgeErrorCode: "INTAKE_JUDGE_BAD_OUTPUT",
    };
    expect(intakeJudgeFailure(other)).toEqual({
      messageKey: "issues.intake.judge.failed",
      canRetry: true,
    });
    expect(intakeJudgeFailure(intakeItem({ judgeState: "failed" }))?.messageKey).toBe(
      "issues.intake.judge.failed",
    );
    const decided = intakeItem({ judgeState: "failed", state: "rejected" });
    expect(intakeJudgeFailure(decided)?.canRetry).toBe(false);
  });

  it("prefills the agent's suggestion and sends only the thread the choice needs", () => {
    const agent = agentIntakeItem().agent;
    if (!agent) throw new Error("fixture must carry an agent suggestion");
    const picked = pickerFromSuggestion(agent);
    expect(picked).toEqual({
      assignee: "existingThread",
      assigneeThread: "t-peer",
      reviewer: "human",
      reviewerThread: "",
    });
    expect(acceptPick(picked)).toEqual({
      assignee: "existingThread",
      assigneeThreadId: "t-peer",
      reviewerKind: "human",
      reviewerThreadId: null,
    });
    expect(acceptPick({ ...picked, assignee: "newThread" }).assigneeThreadId).toBeNull();
    const agentReview = { ...picked, reviewer: "agent" as const, reviewerThread: "t-r" };
    expect(acceptPick(agentReview).reviewerThreadId).toBe("t-r");
  });

  it("round-trips settings through the form draft and keeps the host-written login", () => {
    const { settings } = intakeView();
    const draft = draftFromSettings(settings);
    expect(settingsFromDraft(draft, settings)).toEqual(settings);
    const edited = settingsFromDraft(
      { ...draft, repos: "acme/app\n acme/api \n", feishuAccountId: " cli_app " },
      { ...settings, feishu: { ...settings.feishu, selfOpenId: "ou_me" } },
    );
    expect(edited.github).toEqual({
      enabled: true,
      login: "me-login",
      repos: ["acme/app", "acme/api"],
    });
    expect(edited.feishu.accountId).toBe("cli_app");
    expect(edited.feishu.selfOpenId).toBe("ou_me");
  });

  it("carries the judge model through the draft; following the Agent omits the field", () => {
    const { settings } = intakeView();
    const draft = draftFromSettings({ ...settings, judgeModelKey: "m-fast" } as typeof settings);
    expect(draft.judgeModelKey).toBe("m-fast");
    expect(settingsFromDraft(draft, settings)).toMatchObject({ judgeModelKey: "m-fast" });
    const follow = settingsFromDraft({ ...draft, judgeModelKey: "  " }, settings);
    expect("judgeModelKey" in follow).toBe(false);
  });
});
