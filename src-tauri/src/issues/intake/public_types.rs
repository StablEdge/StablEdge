//! 公开仓库接单（Q308）的数据形状：仓库的公开 / 私有设置与发起人的可信度。
//! 前端类型由这里经 specta 生成（`src/generated/commands.ts`）。

use crate::issues::model::text_enum;
use serde::{Deserialize, Serialize};

text_enum!(
    /// 仓库在派任务里按私有还是公开处理。设置里没写的仓库一律按私有：只收白名单成员 @ 我或指派给我的单。
    /// 公开：按名字列在白名单里的人照旧，其他人按外部人员放行（不自动接入、最低档、限流）。
    #[derive(Default)]
    RepoAccess { #[default] Private => "private", Public => "public" }
);

text_enum!(
    /// 发起人的可信度。`external`：公开仓库里没有按名字列在白名单里的人。
    #[derive(Default)]
    ActorTrust { #[default] Member => "member", External => "external" }
);

/// 连接校验时 GitHub 回报的仓库可见性（`GET /repos/{repo}` 的 `private`）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RepoVisibility {
    pub repo: String,
    pub private: bool,
}
