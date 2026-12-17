import { describe, expect, it } from "vitest";
import type { ConnectPlatformView, IssueSyncTargetOption } from "../../../generated/commands";
import { channelKindOf, channelOffered } from "../connectHubModel";
import {
  choicesWithTarget,
  forgePlatformOf,
  hasTargetStep,
  initialStep,
  NOT_CONNECTED,
  previousStep,
  requestedPlatform,
  stepAfterPlatform,
  trackerSyncPlatform,
  wizardChoices,
  wizardFlow,
  wizardSteps,
  wizardTitleKey,
  type WizardLoginStatus,
} from "./connectWizardModel";

function platform(partial: Partial<ConnectPlatformView> = {}): ConnectPlatformView {
  return {
    platform: "github",
    category: "forge",
    selfHosted: false,
    available: true,
    capabilities: [
      { kind: "repository", supported: true },
      { kind: "issue_sync", supported: true },
    ],
    identities: [],
    bindings: [],
    readFailed: false,
    ...partial,
  };
}

const CONNECTED: WizardLoginStatus = { connected: true, choicePending: false };
const CHOICE_PENDING: WizardLoginStatus = { connected: true, choicePending: true };

describe("平台怎么接", () => {
  it("代码托管在向导里登录，IM 交给远端控制，其余是任务平台", () => {
    expect(wizardFlow("github")).toBe("forge");
    expect(wizardFlow("gitlab")).toBe("forge");
    expect(wizardFlow("gitee")).toBe("forge");
    expect(wizardFlow("lark")).toBe("channel");
    expect(wizardFlow("feishu_project")).toBe("tracker");
    expect(wizardFlow("linear")).toBe("tracker");
    expect(forgePlatformOf("feishu_project")).toBeNull();
  });

  it("任务平台里只有飞书项目接进了任务同步，凭据在向导里填", () => {
    expect(trackerSyncPlatform("feishu_project")).toBe("feishu_project");
    expect(trackerSyncPlatform("linear")).toBeNull();
    expect(trackerSyncPlatform("github")).toBeNull();
    expect(trackerSyncPlatform("lark")).toBeNull();
  });
});

describe("步骤", () => {
  it("只有把任务同步到 GitHub 有第三步；平台没选时先按有算", () => {
    expect(hasTargetStep("github", "issue_sync")).toBe(true);
    expect(hasTargetStep(null, "issue_sync")).toBe(true);
    expect(hasTargetStep("feishu_project", "issue_sync")).toBe(false);
    expect(hasTargetStep("github", "issue_intake")).toBe(false);
    expect(hasTargetStep("github", undefined)).toBe(false);
    expect(wizardSteps("github", "issue_sync")).toEqual(["platform", "login", "target"]);
    expect(wizardSteps("gitlab", undefined)).toEqual(["platform", "login"]);
  });

  it("没给平台从第一步开始；给了平台从登录开始", () => {
    expect(initialStep({}, NOT_CONNECTED)).toBe("platform");
    expect(initialStep({ capability: "issue_sync" }, CONNECTED)).toBe("platform");
    expect(initialStep({ platform: "github" }, NOT_CONNECTED)).toBe("login");
  });

  it("已经连接、不用选账号、后面还有选仓库：跳过登录", () => {
    expect(stepAfterPlatform("github", "issue_sync", CONNECTED)).toBe("target");
    expect(initialStep({ platform: "github", capability: "issue_sync" }, CONNECTED)).toBe("target");
  });

  it("多个账号还没指定用哪个：停在登录让用户选", () => {
    expect(stepAfterPlatform("github", "issue_sync", CHOICE_PENDING)).toBe("login");
  });

  it("没有第三步的，已连接也停在登录（那里显示结果和「完成」）", () => {
    expect(stepAfterPlatform("github", undefined, CONNECTED)).toBe("login");
    expect(stepAfterPlatform("github", "issue_intake", CONNECTED)).toBe("login");
  });

  it("上一步：选仓库退回登录，登录退回选平台，第一步没有上一步", () => {
    expect(previousStep("target")).toBe("login");
    expect(previousStep("login")).toBe("platform");
    expect(previousStep("platform")).toBeNull();
  });
});

describe("标题", () => {
  it("为任务侧的能力来的，标题说要做成的事；否则说连接谁", () => {
    expect(wizardTitleKey("issue_sync", false)).toBe("connectHub.wizard.title.issue_sync");
    expect(wizardTitleKey("issue_intake", true)).toBe("connectHub.wizard.title.issue_intake");
    expect(wizardTitleKey(undefined, true)).toBe("connectHub.wizard.title.platform");
    expect(wizardTitleKey(undefined, false)).toBe("connectHub.wizard.title.default");
    expect(wizardTitleKey("messaging", true)).toBe("connectHub.wizard.title.platform");
  });
});

describe("第一步列哪些平台", () => {
  const github = platform();
  const gitlab = platform({
    platform: "gitlab",
    capabilities: [{ kind: "repository", supported: true }],
  });
  const linear = platform({
    platform: "linear",
    category: "tracker",
    capabilities: [{ kind: "issue_sync", supported: false }],
  });
  const feishuProject = platform({
    platform: "feishu_project",
    category: "tracker",
    available: false,
    capabilities: [{ kind: "issue_sync", supported: true }],
  });
  const lark = platform({
    platform: "lark",
    category: "im",
    capabilities: [
      { kind: "messaging", supported: true },
      { kind: "issue_sync", supported: false },
    ],
  });

  it("指定了能力：只列目录里有这项能力的平台", () => {
    const choices = wizardChoices([github, gitlab, linear, feishuProject, lark], "issue_sync");
    expect(choices.map((choice) => choice.platform)).toEqual([
      "github",
      "linear",
      "feishu_project",
      "lark",
    ]);
  });

  it("能力支持、版本提供：可以连", () => {
    expect(wizardChoices([github], "issue_sync")).toEqual([
      { platform: "github", category: "forge", standing: "ready", otherKinds: [] },
    ]);
  });

  it("能力支持、当前版本不提供：标不提供", () => {
    expect(wizardChoices([feishuProject], "issue_sync")[0].standing).toBe("unavailable");
  });

  it("能力还没有适配器：暂不支持，并带上它已经支持的其他能力", () => {
    expect(wizardChoices([linear], "issue_sync")[0]).toMatchObject({
      standing: "unsupported",
      otherKinds: [],
    });
    expect(wizardChoices([lark], "issue_sync")[0]).toMatchObject({
      standing: "unsupported",
      otherKinds: ["messaging"],
    });
  });

  it("没指定能力：全部列出，一项适配器都没有的标暂不支持", () => {
    const choices = wizardChoices([github, gitlab, linear], undefined);
    expect(choices.map((choice) => [choice.platform, choice.standing])).toEqual([
      ["github", "ready"],
      ["gitlab", "ready"],
      ["linear", "unsupported"],
    ]);
  });

  it("请求里指定的平台：可以连才直接用，否则从选平台开始", () => {
    const all = [github, gitlab, linear, feishuProject];
    expect(requestedPlatform({ platform: "github", capability: "issue_sync" }, all)).toBe("github");
    expect(requestedPlatform({ platform: "gitlab" }, all)).toBe("gitlab");
    // 目录里没有这项能力、暂不支持、当前版本不提供、目录里没有这个平台。
    expect(requestedPlatform({ platform: "gitlab", capability: "issue_sync" }, all)).toBeNull();
    expect(requestedPlatform({ platform: "linear", capability: "issue_sync" }, all)).toBeNull();
    expect(
      requestedPlatform({ platform: "feishu_project", capability: "issue_sync" }, all),
    ).toBeNull();
    expect(requestedPlatform({ platform: "gitee" }, all)).toBeNull();
    expect(requestedPlatform({ capability: "issue_sync" }, all)).toBeNull();
  });

  it("IM 平台能不能连，与远端控制的添加渠道向导同一条件", () => {
    const kind = channelKindOf("lark");
    const offered = kind !== null && channelOffered(kind);
    expect(wizardChoices([lark], "messaging")[0].standing).toBe(offered ? "ready" : "unsupported");
    expect(wizardChoices([lark], undefined)[0].standing).toBe(offered ? "ready" : "unsupported");
  });
});

describe("第三步下拉框里的仓库", () => {
  const listed: IssueSyncTargetOption[] = [
    { target: "acme/app", label: "acme/app" },
    { target: "acme/docs", label: "acme/docs" },
  ];

  it("现在填的不在列表里：补在最前面", () => {
    expect(choicesWithTarget(listed, " acme/old ").map((choice) => choice.target)).toEqual([
      "acme/old",
      "acme/app",
      "acme/docs",
    ]);
  });

  it("已经在列表里或没填：原样", () => {
    expect(choicesWithTarget(listed, "acme/docs")).toEqual(listed);
    expect(choicesWithTarget(listed, "")).toEqual(listed);
  });
});
