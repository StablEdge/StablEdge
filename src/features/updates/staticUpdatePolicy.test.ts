import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: fetchMock }));

import {
  ME_UPDATE_POLICY_URLS,
  UPDATE_DOWNLOAD_PAGE_URL,
  UPDATE_MODE,
} from "../../api/updatePolicyConstants";
import {
  getStaticUpdatePolicy,
  staticDownloadPageUrl,
  staticPolicyFor,
} from "./staticUpdatePolicy";

const URL_POLICY =
  "https://github.com/stabledge/update-probe/releases/latest/download/update-policy.json";
const URL_MIRROR = "https://stabledge.cn/me/update-policy.json";

function response(status: number, body: string) {
  return { ok: status >= 200 && status < 300, status, text: async () => body };
}

describe("staticPolicyFor", () => {
  it("清单版本更高：有更新，按应用内安装", () => {
    const policy = staticPolicyFor({ latest_version: "0.4.6" }, "0.4.5");
    expect(policy.updateAvailable).toBe(true);
    expect(policy.latestVersion).toBe("0.4.6");
    expect(policy.forceUpdate).toBe(false);
    expect(policy.updateMode).toBe(UPDATE_MODE.IN_APP);
    expect(policy.releaseImages).toEqual([]);
    expect(policy.silentInstall).toBe(false);
  });

  it.each([
    ["相同版本", "0.4.6"],
    ["清单版本更低（给旧版本补发后 Latest 被顶掉）", "0.4.5"],
  ])("%s：不提示、不降级", (_label, latest) => {
    const policy = staticPolicyFor(
      { latest_version: latest, min_version: "0.4.7", update_mode: "notify" },
      "0.4.6",
    );
    expect(policy.updateAvailable).toBe(false);
    expect(policy.forceUpdate).toBe(false);
  });

  it("测试版号按预发布比较", () => {
    expect(staticPolicyFor({ latest_version: "0.4.6-test" }, "0.4.5-test").updateAvailable).toBe(
      true,
    );
    expect(staticPolicyFor({ latest_version: "0.4.6-test" }, "0.4.6").updateAvailable).toBe(false);
  });

  it("低于 min_version 才强制", () => {
    const file = { latest_version: "0.4.7", min_version: "0.4.6" };
    expect(staticPolicyFor(file, "0.4.5").forceUpdate).toBe(true);
    expect(staticPolicyFor(file, "0.4.6").forceUpdate).toBe(false);
  });

  it("notify 只提示；不认识的值按应用内安装", () => {
    expect(
      staticPolicyFor({ latest_version: "0.4.6", update_mode: "notify" }, "0.4.5").updateMode,
    ).toBe(UPDATE_MODE.NOTIFY);
    expect(
      staticPolicyFor({ latest_version: "0.4.6", update_mode: "push" }, "0.4.5").updateMode,
    ).toBe(UPDATE_MODE.IN_APP);
  });

  it.each([null, 46, "latest", "0.4", ""])("坏版本号 %j 按没给处理", (latest) => {
    const policy = staticPolicyFor({ latest_version: latest }, "0.4.5");
    expect(policy.updateAvailable).toBe(false);
    expect(policy.latestVersion).toBeNull();
  });

  it("更新说明只收非空字符串", () => {
    expect(
      staticPolicyFor({ latest_version: "0.4.6", release_notes: "修复" }, "0.4.5").releaseNotes,
    ).toBe("修复");
    expect(
      staticPolicyFor({ latest_version: "0.4.6", release_notes: "  " }, "0.4.5").releaseNotes,
    ).toBeNull();
  });
});

describe("staticDownloadPageUrl", () => {
  it.each([
    "https://github.com/stabledge/stabledge/releases",
    "https://stabledge.cn/download",
    "https://www.stabledge.cn/download",
  ])("收 %s", (url) => {
    expect(staticDownloadPageUrl(url)).toBe(url);
  });

  it.each([
    "http://github.com/stabledge/stabledge/releases",
    "http://stabledge.cn/download",
    // 团队版域名不在 Me 的下载白名单里（对齐稿 §4.2）。
    "https://stabledge.com/download",
    "https://www.stabledge.com/download",
    "https://stabledge.cn.evil.example/",
    "https://evil.example/github.com",
    "https://github.com.evil.example/",
    "https://user@github.com/",
    "https://github.com:8443/",
    "javascript:alert(1)",
    42,
    undefined,
  ])("不收 %j，退回包内地址", (url) => {
    expect(staticDownloadPageUrl(url)).toBe(UPDATE_DOWNLOAD_PAGE_URL);
  });
});

describe("getStaticUpdatePolicy", () => {
  beforeEach(() => fetchMock.mockReset());

  it("跟随跳转、不看 Content-Type，按正文解析", async () => {
    fetchMock.mockResolvedValueOnce(response(200, JSON.stringify({ latest_version: "0.4.6" })));
    const policy = await getStaticUpdatePolicy([URL_POLICY], "0.4.5");
    expect(policy.updateAvailable).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(URL_POLICY);
    expect(init.maxRedirections).toBeGreaterThanOrEqual(2);
    expect(init.headers).toBeUndefined();
  });

  it.each([
    ["404（Latest 没挂策略文件）", response(404, "Not Found")],
    ["不是 JSON", response(200, "<html>")],
    ["是数组", response(200, "[]")],
    ["超过大小上限", response(200, `{"x":"${"a".repeat(70 * 1024)}"}`)],
  ])("%s：抛错，由调用方按没有策略处理", async (_label, res) => {
    fetchMock.mockResolvedValueOnce(res);
    await expect(getStaticUpdatePolicy([URL_POLICY], "0.4.5")).rejects.toThrow();
  });

  it("正式地址：先 GitHub，再 stabledge.cn（Q-611）", () => {
    expect(ME_UPDATE_POLICY_URLS).toEqual([
      "https://github.com/stabledge/stabledge/releases/latest/download/update-policy.json",
      URL_MIRROR,
    ]);
  });

  it.each([
    ["连不上", () => fetchMock.mockRejectedValueOnce(new Error("error sending request"))],
    ["404（备用地址还没部署）", () => fetchMock.mockResolvedValueOnce(response(404, ""))],
    ["坏文件", () => fetchMock.mockResolvedValueOnce(response(200, "<html>"))],
  ])("备用地址%s：静默改试 GitHub", async (_label, failFirst) => {
    failFirst();
    fetchMock.mockResolvedValueOnce(response(200, JSON.stringify({ latest_version: "0.4.7" })));
    const policy = await getStaticUpdatePolicy([URL_MIRROR, URL_POLICY], "0.4.6");
    expect(policy.latestVersion).toBe("0.4.7");
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([URL_MIRROR, URL_POLICY]);
  });

  it("备用地址读到就不再问 GitHub", async () => {
    fetchMock.mockResolvedValueOnce(response(200, JSON.stringify({ latest_version: "0.4.7" })));
    await getStaticUpdatePolicy([URL_MIRROR, URL_POLICY], "0.4.6");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("全部失败才抛错，抛最后一个地址的错", async () => {
    fetchMock.mockRejectedValueOnce(new Error("mirror down"));
    fetchMock.mockResolvedValueOnce(response(503, ""));
    await expect(getStaticUpdatePolicy([URL_MIRROR, URL_POLICY], "0.4.6")).rejects.toThrow(
      "update policy HTTP 503",
    );
  });
});
