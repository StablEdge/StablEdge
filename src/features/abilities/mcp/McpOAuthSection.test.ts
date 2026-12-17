import { describe, expect, it } from "vitest";
import type { McpOAuthConfig, McpServerDraft } from "../../../generated/commands";
import { detail } from "./__fixtures__/mcpFixtures";
import { showsOAuthSection } from "./McpOAuthSection";

function withDraft(draft: Partial<McpServerDraft>) {
  const value = detail();
  value.record.draft = { ...value.record.draft, ...draft };
  return value;
}

function oauth(patch: Partial<McpOAuthConfig> = {}): McpOAuthConfig {
  return { scopes: [], resource: null, registration: "dynamic", ...patch };
}

describe("showsOAuthSection", () => {
  it("远程服务器声明了 oauth 才显示登录区块", () => {
    expect(showsOAuthSection(withDraft({ transport: "http", oauth: oauth() }))).toBe(true);
    expect(
      showsOAuthSection(withDraft({ transport: "sse", oauth: oauth({ scopes: ["read"] }) })),
    ).toBe(true);
  });

  it("没声明 oauth 或是本地 stdio 服务器：不显示", () => {
    expect(showsOAuthSection(withDraft({ transport: "http" }))).toBe(false);
    expect(showsOAuthSection(withDraft({ transport: "http", oauth: null }))).toBe(false);
    expect(showsOAuthSection(withDraft({ transport: "stdio", oauth: oauth() }))).toBe(false);
    expect(showsOAuthSection(withDraft({ oauth: oauth() }))).toBe(false);
  });
});
