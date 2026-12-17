//! Agent 两段式安装本地 MCP 服务器（W3 mcp_install，结构文档 §2.1–§2.3）。
//!
//! - [`preview`]：解析 `mcpServers`、改名、校验、风险评估，签发一次性预览票据（不写库）；
//! - [`commit`]：凭票据和用户在安装审批卡（kind=`ability_install`）上的选择，把宿主缓存的
//!   draft 写进 user.db，一律停用、未信任；启用要用户在设置页打开并过信任卡；
//! - [`dto`]：两条 secure 路由的请求 / 响应；[`risk`]：风险码；[`token`]：票据表。
//!
//! 只收本地 stdio，且配置里不能有明文密钥（必须写成 `${secret:…}` / `${env:…}` 引用）。

pub mod commit;
pub mod constants;
#[cfg(test)]
mod contract_tests;
pub mod dto;
pub mod fields;
#[cfg(test)]
mod fields_tests;
pub mod preview;
pub mod risk;
#[cfg(test)]
mod tests;
pub mod token;

use super::codes::McpResult;
use super::events;
use super::service::McpService;
use super::types::McpServerStatus;
use dto::{
    InstallCommitRequest, InstallCommitResponse, InstallPreviewRequest, InstallPreviewResponse,
};
use std::time::Instant;
use token::INSTALL_TOKENS;

/// 写入后要广播的 `(服务器 id, 名字, 状态)`：每个写入的服务器一条，一律停用。
///
/// 手动添加 / 导入不发事件，靠前端 `onAdded → reload()`；这里由 Agent 触发、页面拿不到
/// 命令返回值，故经 `events::publish` 收口（版本号 +1 并广播 `mcp_server_status`），
/// 前端 `useMcpServers` 收到后整表 reload，效果相同。
fn install_notifications(written: &[(String, String)]) -> Vec<(&str, &str, McpServerStatus)> {
    written
        .iter()
        .map(|(id, name)| (id.as_str(), name.as_str(), McpServerStatus::Disabled))
        .collect()
}

impl McpService {
    /// 业务错误一律折成 `status:"error"`；鉴权由路由在调用前完成。
    pub async fn install_preview(&self, request: InstallPreviewRequest) -> InstallPreviewResponse {
        let search = self.search_path();
        let result = self
            .db(move |conn| preview::preview_with(conn, &INSTALL_TOKENS, &request, &search))
            .await;
        match result {
            Ok((preview_token, servers)) => InstallPreviewResponse::Ok {
                preview_token,
                servers,
            },
            Err(error) => error.into(),
        }
    }

    pub async fn install_commit(&self, request: InstallCommitRequest) -> InstallCommitResponse {
        let search = self.search_path();
        let result: McpResult<Vec<(String, String)>> = self
            .db(move |conn| {
                commit::commit_with(conn, &INSTALL_TOKENS, &request, Instant::now(), &search)
            })
            .await;
        match result {
            Ok(written) => {
                for (id, name, status) in install_notifications(&written) {
                    events::publish(events::McpChange::ServerStatus {
                        server_id: id,
                        name,
                        status,
                        last_error: None,
                    });
                }
                InstallCommitResponse::Ok {
                    written: written.into_iter().map(|(_, name)| name).collect(),
                    enabled: constants::INSTALLED_SERVER_ENABLED,
                }
            }
            Err(error) => error.into(),
        }
    }
}
