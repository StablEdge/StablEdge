import type { McpServerSummary } from "../../../generated/commands";
import { MCP_AVAILABLE_STATUSES } from "./constants";

/**
 * 服务器是否「可用」：对话里的模型此刻能看到它至少一个工具。用于对话里的能力选择器
 * （`capabilitySources.ts`）；「已装载 › 全部」不再按它过滤，见 `mcpLoadedServers`。
 *
 * 与宿主的对应（基线 c9bb2376a）：
 * - `src-tauri/src/mcp/catalog.rs::server_usable` 要求 enabled、`policy.check_server` 通过、
 *   `trust::is_trusted`。`service_view.rs::summary` 按 Disabled → PolicyBlocked → ConfigInvalid →
 *   Untrusted → 运行时状态（默认 Idle）的顺序派生状态，所以状态落在
 *   {idle, starting, ready, backoff, faulted}（`MCP_AVAILABLE_STATUSES`）就等价于上面三个条件
 *   再加「配置有效」。运行时的 `needs_auth`（声明了 OAuth、还没登录或登录失效）不算可用：
 *   宿主的登录门直接拒绝调用，要先在 MCP 页登录。
 * - `Catalog::index` 只列至少有一个工具的服务器；工具层去掉 New / Removed、去掉 config 不允许的、
 *   去掉 policy 为 Deny 的。summary 的 `toolCount` 是非 Removed 的数量，减去 `newToolCount`
 *   就是已接受 + 已变更的数量，要求 > 0。
 *
 * 前端对不上的地方：
 * - `project_local` 的项目过滤与同名 shadow 不做：能力页是全局的，不绑定某个对话的项目。
 * - config 的工具允许列表、policy 的 Deny 规则前端拿不到：工具被逐个禁光时这里仍会列出该服务器。
 * - 宿主 `load` 不跑 `validate_draft`，前端会排除 ConfigInvalid；这处差异已转给 W2 评估。
 */
export function isMcpServerAvailable(server: McpServerSummary): boolean {
  if (!MCP_AVAILABLE_STATUSES.has(server.status)) return false;
  return server.toolCount - server.newToolCount > 0;
}

/**
 * 「已装载 › 全部」的 MCP 区块列哪些服务器（用户 11-24 定为方案 B）：和 MCP 页签一样列出全部
 * 已配置的服务器，停用 / 待信任 / 配置错误等靠卡片的状态角标区分。在「全部」里关掉开关，
 * 卡片留在原处、开关变成关，不会像只列可用时那样消失被误认为删除。
 */
export function mcpLoadedServers(servers: readonly McpServerSummary[]): McpServerSummary[] {
  return [...servers];
}
