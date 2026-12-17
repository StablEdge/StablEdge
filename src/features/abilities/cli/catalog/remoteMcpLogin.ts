/**
 * 推荐目录里远程 MCP 条目（`kind=remote_mcp`，如 Linear）的登录调用点。
 *
 * 这类条目不走 `cli_catalog_login`：登录按钮调 P2b 的通用 MCP OAuth 连接命令。P2b 落地前这里只有
 * 判断函数和请求类型占位，调用方拿到 `null` 时不显示登录按钮。
 * TODO(2025-11-26, P2b)：换成 P2b 生成的命令参数类型，并在这里接上 OAuth 连接命令。
 */
import type { CliCatalogView } from "../../../../generated/commands";

/** 与 Rust `CliCatalogLoginKind::McpOauth` 的序列化值一致。 */
export const CATALOG_LOGIN_MCP_OAUTH = "mcp_oauth";

/** P2b MCP OAuth 连接命令的入参占位：目录条目 id 与远程端点。 */
export interface RemoteMcpOAuthConnectRequest {
  catalogId: string;
  url: string;
}

type LoginView = Pick<CliCatalogView, "id" | "login" | "url">;

/** 这个目录条目的登录要走 MCP OAuth（而不是 `cli_catalog_login`）。 */
export function needsRemoteMcpOAuth(view: Pick<CliCatalogView, "login">): boolean {
  return view.login === CATALOG_LOGIN_MCP_OAUTH;
}

/** 给 P2b OAuth 连接命令的请求；不是远程 MCP 条目或没有端点时为 `null`。 */
export function remoteMcpOAuthRequest(view: LoginView): RemoteMcpOAuthConnectRequest | null {
  if (!needsRemoteMcpOAuth(view) || !view.url) return null;
  return { catalogId: view.id, url: view.url };
}
