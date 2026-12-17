import { describe, expect, it } from "vitest";
import type {
  ConnectBinding,
  ConnectIdentity,
  ConnectorAccountConfig,
  ConnectPlatformView,
} from "../../generated/commands";
import {
  BINDING_TARGETS_SHOWN,
  bindingUser,
  capabilityGroups,
  capabilityTone,
  catalogKinds,
  channelAccounts,
  channelIdentityId,
  channelKindOf,
  channelRoleKey,
  platformNameKey,
  platformNoteKey,
  platformStanding,
  targetsSummary,
  visibleBindings,
} from "./connectHubModel";

function identity(partial: Partial<ConnectIdentity> & { id: string }): ConnectIdentity {
  return {
    host: "github.com",
    official: true,
    insecureHttp: false,
    displayName: "alice",
    kind: "personal",
    source: "manual_token",
    addedAt: null,
    forgeAccountKey: null,
    scopes: null,
    missingScopes: [],
    capabilities: [],
    ...partial,
  };
}

function binding(partial: Partial<ConnectBinding> = {}): ConnectBinding {
  return {
    usage: "issue_sync",
    targets: [],
    enabled: false,
    identityId: null,
    identityAmbiguous: false,
    ...partial,
  };
}

function platform(partial: Partial<ConnectPlatformView> = {}): ConnectPlatformView {
  return {
    platform: "github",
    category: "forge",
    selfHosted: false,
    available: true,
    capabilities: [{ kind: "repository", supported: true }],
    identities: [],
    bindings: [],
    readFailed: false,
    ...partial,
  };
}

function account(provider: string, accountId: string, enabled = true): ConnectorAccountConfig {
  return { provider, account_id: accountId, enabled } as ConnectorAccountConfig;
}

describe("平台卡的大状态", () => {
  it("目录里一项适配器都没有：暂不支持（即使版本提供）", () => {
    const linear = platform({
      platform: "linear",
      category: "tracker",
      capabilities: [{ kind: "issue_sync", supported: false }],
    });
    expect(platformStanding(linear)).toBe("unsupported");
  });

  it("有适配器但当前版本不提供：不提供", () => {
    const feishu = platform({
      platform: "feishu_project",
      category: "tracker",
      available: false,
      capabilities: [{ kind: "issue_sync", supported: true }],
    });
    expect(platformStanding(feishu)).toBe("unavailable");
  });

  it("其余可以连接；读取失败不改变这一档", () => {
    expect(platformStanding(platform())).toBe("ready");
    expect(platformStanding(platform({ readFailed: true }))).toBe("ready");
  });

  it("目录能力分成可用与暂不支持两组，保持目录顺序", () => {
    const gitlab = platform({
      platform: "gitlab",
      capabilities: [
        { kind: "repository", supported: true },
        { kind: "ci", supported: true },
        { kind: "issue_sync", supported: false },
      ],
    });
    expect(catalogKinds(gitlab)).toEqual({
      supported: ["repository", "ci"],
      planned: ["issue_sync"],
    });
  });
});

describe("能力归组", () => {
  it("同一状态并成一行；要处理的在前，暂不支持的在最后", () => {
    const groups = capabilityGroups([
      { kind: "repository", state: "available" },
      { kind: "ci", state: "available" },
      { kind: "issue_sync", state: "unsupported" },
      { kind: "issue_intake", state: "needs_reauth" },
    ]);
    expect(groups).toEqual([
      { state: "needs_reauth", kinds: ["issue_intake"] },
      { state: "available", kinds: ["repository", "ci"] },
      { state: "unsupported", kinds: ["issue_sync"] },
    ]);
  });

  it("没有能力时不出行", () => {
    expect(capabilityGroups([])).toEqual([]);
  });

  it("未确认不算可用：不给绿色", () => {
    expect(capabilityTone("available")).toBe("ok");
    expect(capabilityTone("unverified")).not.toBe("ok");
    expect(capabilityTone("needs_reauth")).toBe("bad");
    expect(capabilityTone("unsupported")).toBe("off");
  });
});

describe("IM 渠道账号归到平台卡", () => {
  const accounts = [
    account("lark", "bot-a"),
    account("slack", "team"),
    account("lark", "bot-b", false),
    account("wechat", "me"),
    account("webhook", "hook"),
  ];

  it("按渠道归组，停用的也列出，顺序同配置", () => {
    expect(channelAccounts("lark", accounts).map((a) => a.account_id)).toEqual(["bot-a", "bot-b"]);
    expect(channelAccounts("slack", accounts).map((a) => a.account_id)).toEqual(["team"]);
    expect(channelAccounts("qq", accounts)).toEqual([]);
  });

  it("不是 IM 的平台没有渠道账号；微信和 Webhook 不归到任何卡", () => {
    expect(channelKindOf("github")).toBeNull();
    expect(channelAccounts("github", accounts)).toEqual([]);
    const listed = (
      ["lark", "dingtalk", "wecom", "slack", "discord", "telegram", "qq"] as const
    ).flatMap((id) => channelAccounts(id, accounts));
    expect(listed.map((a) => a.provider)).not.toContain("wechat");
    expect(listed.map((a) => a.provider)).not.toContain("webhook");
  });

  it("身份标识与宿主绑定里的写法一致", () => {
    expect(channelIdentityId("lark", "bot-a")).toBe("channel:lark:bot-a");
  });
});

describe("用途用的是谁", () => {
  const forge = identity({ id: "forge:github.com/alice", displayName: "alice" });
  const other = identity({ id: "forge:github.com/bob", source: "gh_import", displayName: "bob" });
  const plugin = identity({
    id: "sync:feishu_project",
    source: "plugin_credential",
    displayName: null,
  });

  it("指向代码托管账号时给出账号名", () => {
    const user = bindingUser(binding({ identityId: forge.id }), [forge, other], []);
    expect(user).toEqual({ kind: "named", name: "alice" });
  });

  it("身份只有两种说法：有账号名的给出名字，没有账号名的按没有处理", () => {
    // 以前旧同步令牌是第三种（单独标「旧连接」）；它停用后宿主不再把它列成身份。
    expect(bindingUser(binding({ identityId: other.id }), [forge, other], [])).toEqual({
      kind: "named",
      name: "bob",
    });
    expect(bindingUser(binding({ identityId: plugin.id }), [plugin], [])).toEqual({
      kind: "none",
    });
  });

  it("指向 IM 渠道账号时从远端控制的账号里找", () => {
    const user = bindingUser(
      binding({ usage: "issue_intake", identityId: "channel:lark:bot-a" }),
      [],
      [account("lark", "bot-a")],
    );
    expect(user).toEqual({ kind: "named", name: "bot-a" });
  });

  it("没有身份，或身份已不在列表里：按没有处理", () => {
    expect(bindingUser(binding(), [forge], [])).toEqual({ kind: "none" });
    expect(bindingUser(binding({ identityId: "forge:gone" }), [forge], [])).toEqual({
      kind: "none",
    });
    expect(bindingUser(binding({ identityId: "channel:lark:gone" }), [], [])).toEqual({
      kind: "none",
    });
  });

  it("只存着旧同步令牌、没连代码托管账号：用途照列，但没有在用的身份", () => {
    // 宿主此时给的就是这样：同步绑定还在、还启用着，`identityId` 为空，平台上没有身份。
    const sync = binding({ targets: ["acme/app"], enabled: true });
    const view = platform({ identities: [], bindings: [sync, binding({ usage: "issue_intake" })] });
    expect(bindingUser(sync, view.identities, [])).toEqual({ kind: "none" });
    expect(visibleBindings(view, false)).toEqual([sync]);
    // 身份标识指向已经不列的旧令牌（`sync:github`）时同样按没有处理。
    expect(bindingUser(binding({ identityId: "sync:github" }), [forge], [])).toEqual({
      kind: "none",
    });
  });
});

describe("要显示的用途", () => {
  const empty = binding();
  const configured = binding({ usage: "issue_intake", targets: ["acme/app"], enabled: true });

  it("没连过的平台只显示配置过的用途", () => {
    const view = platform({ bindings: [empty, configured] });
    expect(visibleBindings(view, false)).toEqual([configured]);
  });

  it("已有身份时没配置的用途也列出来", () => {
    const view = platform({ bindings: [empty, configured] });
    expect(visibleBindings(view, true)).toEqual([empty, configured]);
  });

  it("目标多了只列前几个，其余计数", () => {
    const targets = ["a", "b", "c", "d", "e"];
    expect(targetsSummary(targets)).toEqual({
      shown: targets.slice(0, BINDING_TARGETS_SHOWN),
      more: targets.length - BINDING_TARGETS_SHOWN,
    });
    expect(targetsSummary(["a"])).toEqual({ shown: ["a"], more: 0 });
  });
});

describe("平台名", () => {
  it("每个平台都有带命名空间的文案键", () => {
    const ids = [
      "github",
      "gitlab",
      "gitee",
      "feishu_project",
      "linear",
      "lark",
      "dingtalk",
      "wecom",
      "slack",
      "discord",
      "telegram",
      "qq",
    ] as const;
    for (const id of ids) expect(platformNameKey(id), id).toMatch(/^(settings|pages|kb):.+/);
  });
});

describe("飞书的两套凭据", () => {
  it("消息机器人和飞书项目两张卡各有一句说明，其他平台没有", () => {
    expect(platformNoteKey("lark")).toBe("connectHub.note.lark");
    expect(platformNoteKey("feishu_project")).toBe("connectHub.note.feishu_project");
    expect(platformNoteKey("github")).toBeNull();
    expect(platformNoteKey("slack")).toBeNull();
  });

  it("只有飞书的渠道账号写明是消息机器人", () => {
    expect(channelRoleKey("lark")).toBe("connectHub.role.larkBot");
    expect(channelRoleKey("dingtalk")).toBeNull();
    expect(channelRoleKey("feishu_project")).toBeNull();
  });
});
