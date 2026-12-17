import { describe, expect, it } from "vitest";
import {
  FORGE_DEFAULT_PLATFORM,
  FORGE_PLATFORM_HOSTS,
  hostAfterPlatformChange,
  isServerAddressPlatform,
  prefilledHost,
} from "./forgeHostField";

describe("主机一栏的预填", () => {
  it("GitHub、Gitee 预填官方主机，GitLab 不预填", () => {
    expect(prefilledHost("github")).toBe("github.com");
    expect(prefilledHost("gitee")).toBe("gitee.com");
    expect(prefilledHost("gitlab")).toBe("");
  });

  it("默认平台在下拉里，且有预填值", () => {
    expect(FORGE_PLATFORM_HOSTS.map((entry) => entry.value)).toContain(FORGE_DEFAULT_PLATFORM);
    expect(prefilledHost(FORGE_DEFAULT_PLATFORM)).not.toBe("");
  });

  it("只有 GitLab 这一栏叫服务器地址", () => {
    expect(isServerAddressPlatform("gitlab")).toBe(true);
    expect(isServerAddressPlatform("github")).toBe(false);
    expect(isServerAddressPlatform("gitee")).toBe(false);
  });
});

describe("换平台后主机一栏", () => {
  it("没动过预填值：换到 GitLab 清空，不把 github.com 带过去", () => {
    expect(hostAfterPlatformChange("github", "gitlab", "github.com")).toBe("");
  });

  it("没动过预填值：换到别的平台换成它的官方主机", () => {
    expect(hostAfterPlatformChange("github", "gitee", "github.com")).toBe("gitee.com");
  });

  it("从 GitLab 空着换走：填上新平台的官方主机", () => {
    expect(hostAfterPlatformChange("gitlab", "github", "")).toBe("github.com");
    expect(hostAfterPlatformChange("gitlab", "github", "  ")).toBe("github.com");
  });

  it("用户自己填过的地址保留", () => {
    expect(hostAfterPlatformChange("gitlab", "github", "git.corp")).toBe("git.corp");
    expect(hostAfterPlatformChange("github", "gitlab", "ghe.corp:8443")).toBe("ghe.corp:8443");
  });

  it("在 GitLab 上手填了 gitlab.com 再换走：算用户填的，保留", () => {
    expect(hostAfterPlatformChange("gitlab", "gitee", "gitlab.com")).toBe("gitlab.com");
  });
});
