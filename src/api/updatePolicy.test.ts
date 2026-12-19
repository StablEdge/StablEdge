import { beforeEach, describe, expect, it, vi } from "vitest";

const getAgentMock = vi.hoisted(() => vi.fn());
const getAgentAbsoluteMock = vi.hoisted(() => vi.fn());

vi.mock("./client", () => ({
  apiClient: {
    getAgent: getAgentMock,
    getAgentAbsolute: getAgentAbsoluteMock,
  },
}));

import { getUpdatePolicy, updatePolicyTestUtils } from "./updatePolicy";
import { UPDATE_DOWNLOAD_PAGE_URL, UPDATE_MODE } from "./updatePolicyConstants";
import { parseWindowsBuild, resolveUpdateTarget, updateTargetForApp } from "./updateTarget";

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("resolvePolicyTarget", () => {
  it("Windows 11 母版使用 DAB 对应目标", () => {
    expect(updatePolicyTestUtils.resolvePolicyTarget("windows-x86_64")).toEqual({
      target: "windows-11",
      arch: "x86_64",
      osVersion: "11",
    });
  });

  it("保留 macOS ARM 架构", () => {
    expect(updatePolicyTestUtils.resolvePolicyTarget("darwin-aarch64")).toEqual({
      target: "macos",
      arch: "aarch64",
    });
  });

  // mac 分支（保护清单 §38）：macOS 两架构各出独立安装包，架构显式匹配。
  it("macOS 架构显式匹配：宿主串 macos-<arch>，Intel 认 x86_64 / x64，认不出的不当 Intel", () => {
    const archOf = (p: string) => updatePolicyTestUtils.resolvePolicyTarget(p).arch;
    expect(archOf("macos-aarch64")).toBe("aarch64");
    expect(archOf("macos-arm64")).toBe("aarch64");
    expect(archOf("macos-x86_64")).toBe("x86_64");
    expect(archOf("darwin-x64")).toBe("x86_64");
    expect(archOf("macos-powerpc")).toBe("unknown");
    expect(archOf("macos")).toBe("unknown");
    expect(updatePolicyTestUtils.resolvePolicyTarget("macos-x86_64").target).toBe("macos");
  });

  it("Windows 架构判定保持原样（不含 aarch64 即 x86_64）", () => {
    const archOf = (p: string) => updatePolicyTestUtils.resolvePolicyTarget(p).arch;
    expect(archOf("windows-x86_64")).toBe("x86_64");
    expect(archOf("windows-aarch64")).toBe("aarch64");
    expect(archOf("windows")).toBe("x86_64");
  });

  it("Win11 包装在 Win10（build 19045）上走 windows-10 通道", () => {
    expect(updatePolicyTestUtils.resolvePolicyTarget("windows-x86_64", 19045)).toEqual({
      target: "windows-10",
      arch: "x86_64",
      osVersion: "10",
    });
  });

  it("build 22000 起算 Windows 11", () => {
    expect(updatePolicyTestUtils.resolvePolicyTarget("windows-x86_64", 22000)).toEqual({
      target: "windows-11",
      arch: "x86_64",
      osVersion: "11",
    });
    expect(updatePolicyTestUtils.resolvePolicyTarget("windows-x86_64", 21999)).toEqual({
      target: "windows-10",
      arch: "x86_64",
      osVersion: "10",
    });
  });

  it("build 22631 走 windows-11 通道", () => {
    expect(updatePolicyTestUtils.resolvePolicyTarget("windows-aarch64", 22631)).toEqual({
      target: "windows-11",
      arch: "aarch64",
      osVersion: "11",
    });
  });

  it("取不到 build 时回退到 windows-11，和改动前一致", () => {
    const fallback = { target: "windows-11", arch: "x86_64", osVersion: "11" };
    expect(updatePolicyTestUtils.resolvePolicyTarget("windows-x86_64", null)).toEqual(fallback);
    expect(updatePolicyTestUtils.resolvePolicyTarget("windows-x86_64")).toEqual(fallback);
  });

  it("非 Windows 平台不受 build 影响", () => {
    expect(updatePolicyTestUtils.resolvePolicyTarget("darwin-aarch64", 19045)).toEqual({
      target: "macos",
      arch: "aarch64",
    });
    expect(updatePolicyTestUtils.resolvePolicyTarget("macos-x86_64", 22631)).toEqual({
      target: "macos",
      arch: "x86_64",
    });
    expect(updatePolicyTestUtils.resolvePolicyTarget("linux-x86_64", 19045)).toEqual({
      target: "linux",
      arch: "x86_64",
    });
  });
});

describe("parseWindowsBuild / updateTargetForApp", () => {
  it("从 os_version 的第三段取 build", () => {
    expect(parseWindowsBuild("10.0.19045.5371")).toBe(19045);
    expect(parseWindowsBuild("10.0.22631.4317")).toBe(22631);
    expect(parseWindowsBuild("10.0.22000")).toBe(22000);
  });

  it("格式不对或缺失时返回 null", () => {
    const malformed = [undefined, null, "", "14.5", "10.0", "10.0.abc.1", "10.0.-1.0", "10.0.0.0"];
    for (const value of malformed) {
      expect(parseWindowsBuild(value)).toBeNull();
    }
  });

  it("按 app_version_info 的 platform 与 os_version 算通道", () => {
    expect(
      updateTargetForApp({ platform: "windows-x86_64", os_version: "10.0.19045.5371" }),
    ).toEqual({ target: "windows-10", arch: "x86_64", osVersion: "10" });
    expect(
      updateTargetForApp({ platform: "windows-x86_64", os_version: "10.0.26100.2033" }),
    ).toEqual({ target: "windows-11", arch: "x86_64", osVersion: "11" });
    expect(updateTargetForApp({ platform: "windows-x86_64", os_version: "" })).toEqual({
      target: "windows-11",
      arch: "x86_64",
      osVersion: "11",
    });
    expect(updateTargetForApp({ platform: "darwin-aarch64", os_version: "14.5" })).toEqual({
      target: "macos",
      arch: "aarch64",
    });
  });
});

describe("策略请求带上通道", () => {
  it("Win10 build 请求 windows-10 / os_version=10", async () => {
    vi.stubEnv("VITE_STABLEDGE_UPDATE_POLICY_ENDPOINT", "");
    getAgentMock.mockResolvedValue({ update_available: false });

    await getUpdatePolicy("0.4.6", resolveUpdateTarget("windows-x86_64", 19045));

    const path = String(getAgentMock.mock.calls[0]?.[0]);
    const query = new URLSearchParams(path.slice(path.indexOf("?") + 1));
    expect(query.get("target")).toBe("windows-10");
    expect(query.get("os_version")).toBe("10");
    expect(query.get("arch")).toBe("x86_64");
  });

  it("macOS 不带 os_version", async () => {
    vi.stubEnv("VITE_STABLEDGE_UPDATE_POLICY_ENDPOINT", "");
    getAgentMock.mockResolvedValue({ update_available: false });

    await getUpdatePolicy("0.4.6", resolveUpdateTarget("darwin-aarch64", 19045));

    const path = String(getAgentMock.mock.calls[0]?.[0]);
    const query = new URLSearchParams(path.slice(path.indexOf("?") + 1));
    expect(query.get("target")).toBe("macos");
    expect(query.has("os_version")).toBe(false);
  });

  it("测试构建使用显式 policy 端点", async () => {
    vi.stubEnv(
      "VITE_STABLEDGE_UPDATE_POLICY_ENDPOINT",
      "http://10.0.0.91:5014/api/v1/desktop-agent/updates/policy",
    );
    getAgentAbsoluteMock.mockResolvedValue({
      update_available: true,
      latest_version: "0.3.6",
      force_update: true,
      release_notes: "",
    });

    await expect(
      getUpdatePolicy("0.3.5", resolveUpdateTarget("windows-x86_64")),
    ).resolves.toMatchObject({
      updateAvailable: true,
      latestVersion: "0.3.6",
      forceUpdate: true,
    });
    expect(getAgentAbsoluteMock).toHaveBeenCalledWith(
      expect.stringContaining(
        "http://10.0.0.91:5014/api/v1/desktop-agent/updates/policy?current_version=0.3.5",
      ),
    );
  });
});

async function policyFrom(extra: Record<string, unknown>) {
  // 本机 .env 里配了测试端点时也走默认路径，结果不随环境变。
  vi.stubEnv("VITE_STABLEDGE_UPDATE_POLICY_ENDPOINT", "");
  getAgentMock.mockResolvedValue({
    update_available: true,
    latest_version: "0.4.5",
    force_update: false,
    release_notes: "",
    ...extra,
  });
  return getUpdatePolicy("0.4.4", resolveUpdateTarget("windows-x86_64"));
}

describe("静默安装与放量字段", () => {
  it("服务端没有这两个字段时：只提示、不限放量", async () => {
    await expect(policyFrom({})).resolves.toMatchObject({
      silentInstall: false,
      rolloutPercent: 100,
    });
  });

  it("原样采用合法值", async () => {
    await expect(policyFrom({ silent_install: true, rollout_percent: 25 })).resolves.toMatchObject({
      silentInstall: true,
      rolloutPercent: 25,
    });
    await expect(policyFrom({ silent_install: false, rollout_percent: 0 })).resolves.toMatchObject({
      silentInstall: false,
      rolloutPercent: 0,
    });
  });

  it("silent_install 只认布尔 true，别的写法都按 false", async () => {
    for (const value of ["true", 1, null, {}]) {
      await expect(policyFrom({ silent_install: value })).resolves.toMatchObject({
        silentInstall: false,
      });
    }
  });

  it("rollout_percent 不是有限数字时按不限处理", async () => {
    for (const value of ["50", null, Number.NaN, Number.POSITIVE_INFINITY, true]) {
      await expect(policyFrom({ rollout_percent: value })).resolves.toMatchObject({
        rolloutPercent: 100,
      });
    }
  });

  it("rollout_percent 小数向下取整，越界收回到 0～100", async () => {
    await expect(policyFrom({ rollout_percent: 12.9 })).resolves.toMatchObject({
      rolloutPercent: 12,
    });
    await expect(policyFrom({ rollout_percent: -5 })).resolves.toMatchObject({
      rolloutPercent: 0,
    });
    await expect(policyFrom({ rollout_percent: 250 })).resolves.toMatchObject({
      rolloutPercent: 100,
    });
  });
});

describe("只提示模式字段", () => {
  it("服务端没有这个字段时：应用内安装", async () => {
    await expect(policyFrom({})).resolves.toMatchObject({
      updateMode: UPDATE_MODE.IN_APP,
    });
  });

  it("update_mode 只认 notify，别的写法都按应用内安装", async () => {
    await expect(policyFrom({ update_mode: "notify" })).resolves.toMatchObject({
      updateMode: UPDATE_MODE.NOTIFY,
    });
    for (const value of ["in_app", "NOTIFY", "notify ", "silent", "", null, true, 1]) {
      await expect(policyFrom({ update_mode: value })).resolves.toMatchObject({
        updateMode: UPDATE_MODE.IN_APP,
      });
    }
  });
});

describe("下载页地址（DAB 0.4.7）", () => {
  const site = "https://stabledge.example.test/download";
  const page = "https://page.example.test/download";

  it.each([
    ["站点地址优先", { download_site_url: site, download_page_url: page }, site],
    ["站点地址为 null 时用旧字段", { download_site_url: null, download_page_url: page }, page],
    ["两个都没有时用包内常量", {}, UPDATE_DOWNLOAD_PAGE_URL],
    [
      "不是 https 的不收",
      { download_site_url: "http://x.test", download_page_url: 1 },
      UPDATE_DOWNLOAD_PAGE_URL,
    ],
    ["前后空白去掉", { download_site_url: ` ${site} ` }, site],
  ])("%s", async (_label, fields, expected) => {
    await expect(policyFrom(fields)).resolves.toMatchObject({ downloadPageUrl: expected });
  });
});
