/** 连接向导「登录」这一步算不算已连接、要不要选账号。从 `connectWizardModel.test.ts` 拆出。 */
import { describe, expect, it } from "vitest";
import type { ForgeAccountInfo, ForgePlatform } from "../../../generated/commands";
import {
  forgeAccountsOn,
  isTaskScoped,
  loginSettled,
  NOT_CONNECTED,
  wizardLoginStatus,
  type WizardLoginStatus,
} from "./connectWizardModel";

function account(key: string, platformId: ForgePlatform, host: string): ForgeAccountInfo {
  return { key, platform: platformId, host, login: key } as ForgeAccountInfo;
}

const CONNECTED: WizardLoginStatus = { connected: true, choicePending: false };

describe("登录这一步的状态", () => {
  const accounts = [
    account("a", "github", "github.com"),
    account("b", "gitlab", "gitlab.example.com"),
  ];
  const base = { accounts, syncConnected: false, pinnedAccountKey: "" };

  it("只是加账号：看这个平台上有没有账号", () => {
    expect(wizardLoginStatus({ ...base, platform: "gitlab", capability: undefined })).toEqual(
      CONNECTED,
    );
    expect(wizardLoginStatus({ ...base, platform: "gitee", capability: undefined })).toEqual(
      NOT_CONNECTED,
    );
    expect(forgeAccountsOn(accounts, "gitlab").map((item) => item.key)).toEqual(["b"]);
  });

  it("给任务侧用：有账号不算，要任务同步拿得到凭据才算", () => {
    const input = { ...base, platform: "github", capability: "issue_sync" } as const;
    expect(isTaskScoped("github", "issue_sync")).toBe(true);
    expect(wizardLoginStatus(input).connected).toBe(false);
    expect(wizardLoginStatus({ ...input, syncConnected: true }).connected).toBe(true);
  });

  it("给任务侧用：以宿主算出的为准，前端的账号列表还没读到时也算已连接", () => {
    const status = wizardLoginStatus({
      platform: "github",
      capability: "issue_intake",
      accounts: [],
      syncConnected: true,
      pinnedAccountKey: "",
    });
    expect(status).toEqual(CONNECTED);
  });

  it("多个 github.com 账号：没指定时要选，指定了（且还在）就不用", () => {
    const two = [account("a", "github", "github.com"), account("c", "github", "GitHub.com")];
    const input = {
      platform: "github",
      capability: "issue_sync",
      accounts: two,
      syncConnected: true,
    } as const;
    expect(wizardLoginStatus({ ...input, pinnedAccountKey: "" }).choicePending).toBe(true);
    expect(wizardLoginStatus({ ...input, pinnedAccountKey: "c" }).choicePending).toBe(false);
    expect(wizardLoginStatus({ ...input, pinnedAccountKey: "gone" }).choicePending).toBe(true);
  });

  it("自建服务器上的 GitHub 账号不算任务侧的候选", () => {
    const mixed = [account("a", "github", "github.com"), account("e", "github", "ghe.example.com")];
    const status = wizardLoginStatus({
      platform: "github",
      capability: "issue_sync",
      accounts: mixed,
      syncConnected: true,
      pinnedAccountKey: "",
    });
    expect(status.choicePending).toBe(false);
  });

  it("任务平台和 IM 不在向导里登录", () => {
    expect(
      wizardLoginStatus({ ...base, platform: "feishu_project", capability: "issue_sync" }),
    ).toBe(NOT_CONNECTED);
    expect(isTaskScoped("feishu_project", "issue_sync")).toBe(false);
    expect(isTaskScoped("github", undefined)).toBe(false);
  });

  it("只是加账号的，这一次连上一个才算做完；给任务侧用的，有身份就算", () => {
    expect(loginSettled(CONNECTED, false, false)).toBe(false);
    expect(loginSettled(CONNECTED, false, true)).toBe(true);
    expect(loginSettled(CONNECTED, true, false)).toBe(true);
    expect(loginSettled(NOT_CONNECTED, true, true)).toBe(false);
  });
});
