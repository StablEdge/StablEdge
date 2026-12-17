//! 来源接口常量：GitHub REST（2022-11-28）。路径只在日志里记模板。

/// 生产 API 基址。测试经 [`super::Endpoints`] 注入本地 mock 地址。
pub const GITHUB_API_BASE: &str = "https://api.github.com";

/// GitHub：列 issue / PR（含 `pull_request` 字段的是 PR）、列仓库内全部 issue / PR 评论、发评论。
pub const GH_TEMPLATE_ISSUES: &str = "/repos/{repo}/issues";
pub const GH_TEMPLATE_COMMENTS: &str = "/repos/{repo}/issues/comments";
pub const GH_TEMPLATE_ISSUE_COMMENTS: &str = "/repos/{repo}/issues/{n}/comments";
pub const GH_TEMPLATE_REPO: &str = "/repos/{repo}";
/// 按 id 取单条 issue / PR 评论（接入时回拉 `thread_followup` 评论正文，Q315 后续）。
pub const GH_TEMPLATE_COMMENT: &str = "/repos/{repo}/issues/comments/{id}";
pub const GH_PATH_USER: &str = "/user";
pub const GH_PER_PAGE: &str = "100";
pub const GH_STATE_OPEN: &str = "open";
pub const GH_SORT_UPDATED: &str = "updated";
pub const GH_DIRECTION_ASC: &str = "asc";
/// 发起人是机器人（`user.type`）。
pub const GH_USER_TYPE_BOT: &str = "Bot";
/// classic token 的作用域头；fine-grained token 没有这个头，只能逐仓库探测。
pub const GH_HEADER_SCOPES: &str = "x-oauth-scopes";
/// classic token：私有仓库要 `repo`，只读写公开仓库时 `public_repo` 也够。
pub const GH_SCOPE_REPO: &str = "repo";
pub const GH_SCOPE_PUBLIC_REPO: &str = "public_repo";
/// 设置页「缺的权限」里显示的名字。
pub const GH_PERMISSION_ISSUES_READ: &str = "issues:read";
pub const GH_PERMISSION_ISSUES_ENABLED: &str = "issues:enabled";
pub const GH_THREAD_PREFIX: &str = "github:";
pub const GH_ISSUE_SEPARATOR: &str = "#";
/// `@login` 的边界：GitHub 用户名只含字母、数字、连字符。
pub const GH_MENTION_PREFIX: char = '@';
