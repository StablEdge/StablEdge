import { describe, expect, it } from "vitest";
import {
  CATALOG_LOGIN_MCP_OAUTH,
  needsRemoteMcpOAuth,
  remoteMcpOAuthRequest,
} from "./remoteMcpLogin";

const LINEAR_URL = "https://mcp.linear.app/mcp";

describe("remoteMcpLogin", () => {
  it("只有 mcp_oauth 登录方式的条目走 MCP OAuth", () => {
    expect(needsRemoteMcpOAuth({ login: CATALOG_LOGIN_MCP_OAUTH })).toBe(true);
    expect(needsRemoteMcpOAuth({ login: "device_code" })).toBe(false);
    expect(needsRemoteMcpOAuth({ login: "terminal" })).toBe(false);
  });

  it("远程 MCP 条目给出 OAuth 请求占位，CLI 条目和缺端点的条目为 null", () => {
    expect(
      remoteMcpOAuthRequest({ id: "linear-mcp", login: CATALOG_LOGIN_MCP_OAUTH, url: LINEAR_URL }),
    ).toEqual({ catalogId: "linear-mcp", url: LINEAR_URL });
    expect(remoteMcpOAuthRequest({ id: "glab", login: "terminal", url: null })).toBeNull();
    expect(
      remoteMcpOAuthRequest({ id: "linear-mcp", login: CATALOG_LOGIN_MCP_OAUTH, url: null }),
    ).toBeNull();
  });
});
