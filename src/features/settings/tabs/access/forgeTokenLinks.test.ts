import { describe, expect, it } from "vitest";
import { forgeTokenServer, forgeTokenUrl, supportsDeviceFlow } from "./forgeTokenLinks";

describe("forgeTokenUrl", () => {
  it("GitHub 预填 classic 令牌的权限与名称", () => {
    expect(forgeTokenUrl("github", "github.com")).toBe(
      "https://github.com/settings/tokens/new?scopes=repo%2Cread%3Aorg&description=StablEdge",
    );
  });

  it("GitHub Enterprise Server 用同一路径", () => {
    expect(forgeTokenUrl("github", "GHE.corp:8443")).toBe(
      "https://ghe.corp:8443/settings/tokens/new?scopes=repo%2Cread%3Aorg&description=StablEdge",
    );
  });

  it("GitLab 预填名称与 api 权限，支持自建实例", () => {
    expect(forgeTokenUrl("gitlab", "gitlab.com")).toBe(
      "https://gitlab.com/-/user_settings/personal_access_tokens?name=StablEdge&scopes=api",
    );
    expect(forgeTokenUrl("gitlab", "https://git.corp/")).toBe(
      "https://git.corp/-/user_settings/personal_access_tokens?name=StablEdge&scopes=api",
    );
  });

  it("Gitee 打开令牌管理页", () => {
    expect(forgeTokenUrl("gitee", "gitee.com")).toBe(
      "https://gitee.com/profile/personal_access_tokens",
    );
  });

  it("主机不合法时不给地址", () => {
    expect(forgeTokenUrl("github", "")).toBeNull();
    expect(forgeTokenUrl("github", "user:pw@github.com")).toBeNull();
    expect(forgeTokenUrl("gitlab", "ftp://git.corp")).toBeNull();
  });
});

describe("forgeTokenServer", () => {
  it("给出按钮上写的服务器：小写、带端口、不带协议和路径", () => {
    expect(forgeTokenServer("gitlab.mycorp.com")).toBe("gitlab.mycorp.com");
    expect(forgeTokenServer(" GitLab.MyCorp.com:8443 ")).toBe("gitlab.mycorp.com:8443");
    expect(forgeTokenServer("http://git.corp/group/project")).toBe("git.corp");
  });

  it("和实际打开的地址是同一台", () => {
    const host = "https://Git.Corp:8443/";
    const url = forgeTokenUrl("gitlab", host);
    expect(url).not.toBeNull();
    expect(new URL(url!).host).toBe(forgeTokenServer(host));
  });

  it("地址没填或不合法时没有服务器", () => {
    expect(forgeTokenServer("")).toBeNull();
    expect(forgeTokenServer("user:pw@git.corp")).toBeNull();
    expect(forgeTokenServer("ftp://git.corp")).toBeNull();
  });
});

describe("supportsDeviceFlow", () => {
  it("只有 github.com 支持设备码登录", () => {
    expect(supportsDeviceFlow("github", "github.com")).toBe(true);
    expect(supportsDeviceFlow("github", " GitHub.com ")).toBe(true);
    expect(supportsDeviceFlow("github", "ghe.corp")).toBe(false);
    expect(supportsDeviceFlow("gitlab", "gitlab.com")).toBe(false);
  });
});
