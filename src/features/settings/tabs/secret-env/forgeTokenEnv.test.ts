import { describe, expect, it } from "vitest";
import { FORGE_TOKEN_ENVS, forgeTokenPlatform } from "./forgeTokenEnv";

// 锁住名单：要和宿主 `src-tauri/src/cicd/token_env.rs` 的 `TOKEN_ENVS` 一致，改了两边一起改。
describe("forgeTokenEnv", () => {
  it("只有 GH_TOKEN / GITLAB_TOKEN 是代码托管令牌", () => {
    expect([...FORGE_TOKEN_ENVS.entries()]).toEqual([
      ["GH_TOKEN", "github"],
      ["GITLAB_TOKEN", "gitlab"],
    ]);
  });

  it("按名字查平台，其余变量返回 null", () => {
    expect(forgeTokenPlatform("GH_TOKEN")).toBe("github");
    expect(forgeTokenPlatform("GITLAB_TOKEN")).toBe("gitlab");
    for (const name of ["GITHUB_TOKEN", "GH_TOKENX", "gh_token", "OPENAI_API_KEY", ""]) {
      expect(forgeTokenPlatform(name)).toBeNull();
    }
  });
});
