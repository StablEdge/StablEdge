//! CI/CD：把用户项目的 CI（GitHub Actions / GitLab CI）对齐到本地项目。
//!
//! 调用方向：前端 → `commands::cicd`（薄入口）/ Agent → `security::server::routes::cicd`
//! → [`service`] / [`actions`] → [`platform`] → 平台 HTTPS API（复用 `forge` 的账号与客户端）。
//!
//! - 对齐：本地仓库根 → 远端（默认 origin）→ 平台仓库 + 账号（[`resolve`]）；本地 HEAD /
//!   upstream / 未提交改动（[`localgit`]）；本地 CI 配置文件（[`workflows`]）；日志里的
//!   `路径:行` → 本地文件（[`logs`]）；产物 → 本机下载目录（[`artifacts`]）；
//! - 跟踪：宿主唯一的 [`tracker`]，跟踪项持久化在 `<user_root>/cicd/`，重启后恢复；
//! - CI/CD 对话：对话与所绑本地仓库记录在 `<user_root>/cicd/conversations.json`（[`conversations`]）；
//! - 代码托管令牌与密钥环境变量 `GH_TOKEN` / `GITLAB_TOKEN` 双向打通（[`token_env`]）；
//! - 令牌只在宿主内使用，任何返回值、事件与日志都不含令牌；日志片段先脱敏。
//!
//! 设计见 `docs/ability/云端构建方案.md`（CI/CD 方案）。

pub mod actions;
pub mod agent;
pub mod artifacts;
pub mod codes;
pub mod constants;
pub mod conversations;
pub mod github;
pub mod gitlab;
pub mod lint;
pub mod localgit;
pub mod logs;
pub mod normalize;
pub mod platform;
pub mod preflight;
mod relocate;
pub mod resolve;
pub mod service;
pub mod store;
pub mod token_env;
pub mod track_logic;
pub mod tracker;
pub mod transfer;
pub mod turn_context;
pub mod types;
pub mod workflows;
