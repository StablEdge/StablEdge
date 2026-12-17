import { afterEach, describe, expect, it, vi } from "vitest";

/** 「打开下载页」按品牌分开取：团队版不变，Me 指向 GitHub 发行页（Q-531）。 */
describe("UPDATE_DOWNLOAD_PAGE_URL 按品牌", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("团队版用官网下载页", async () => {
    vi.stubEnv("VITE_STABLEDGE_FLAVOR", "");
    vi.resetModules();
    const c = await import("./updatePolicyConstants");
    expect(c.UPDATE_DOWNLOAD_PAGE_URL).toBe(c.TEAM_DOWNLOAD_PAGE_URL);
  });

  it("Me 用开源仓库的最新发行页", async () => {
    vi.stubEnv("VITE_STABLEDGE_FLAVOR", "me");
    vi.resetModules();
    const c = await import("./updatePolicyConstants");
    expect(c.UPDATE_DOWNLOAD_PAGE_URL).toBe(c.ME_DOWNLOAD_PAGE_URL);
  });
});
