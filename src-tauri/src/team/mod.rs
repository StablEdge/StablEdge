//! Agent Team 的宿主侧：角色库与团队定义（`team.db`）及其校验，办公室对话的绑定，
//! 以及每轮交给 Sidecar 的团队快照。
//!
//! 与对话页的两个子代理（研究员、操作员）完全分开：这里的角色只在团队里用。

pub mod codes;
pub mod constants;
pub mod conversations;
mod migrations;
pub mod model;
pub mod policy;
pub mod role_experience;
pub mod role_knowledge;
pub mod role_memory;
pub mod roles;
pub mod runtime;
pub mod store;
pub mod tasks;
mod tasks_model;
pub mod teams;
pub mod workspace_changes;

#[cfg(test)]
#[path = "tests.rs"]
mod tests;

#[cfg(test)]
#[path = "runtime_tests.rs"]
mod runtime_tests;

#[cfg(test)]
#[path = "role_memory_tests.rs"]
mod role_memory_tests;

#[cfg(test)]
#[path = "role_experience_tests.rs"]
mod role_experience_tests;

#[cfg(test)]
#[path = "role_knowledge_tests.rs"]
mod role_knowledge_tests;

#[cfg(test)]
#[path = "workspace_changes_tests.rs"]
mod workspace_changes_tests;

#[cfg(test)]
#[path = "migrations_tests.rs"]
mod migrations_tests;

#[cfg(test)]
#[path = "tasks_tests.rs"]
mod tasks_tests;
