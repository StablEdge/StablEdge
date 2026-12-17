//! `power_pack` 域：功力包（Power Pack）的 Tauri 命令。
//!
//! 功力包是用户起名的一组能力点名清单（Skill、Skill 合集、MCP 服务 / 工具、插件、CLI、云端知识库
//! 文件夹），在「/」菜单里选中后只对这一条消息生效。宿主只管清单的增删改查与导入导出；
//! 召唤时的展开在前端，sidecar 只收到展开后的 `explicit_skills` / `explicit_capabilities` 与
//! `explicit_packs` 摘要。导入只写清单，从不调用任何安装命令。
//!
//! - [`crud`]：列表、读取、保存（新建 / 更新）、置顶、删除、复制；
//! - [`transfer`]：导出文本、导入预览、导入提交；
//! - 规则（查重、上限、种类白名单、导入改名）在 `rules`，文件格式在 `file_format`，错误码在 [`codes`]。

pub mod codes;
pub(crate) mod crud;
mod file_format;
mod rules;
mod store;
#[cfg(feature = "gui")]
pub(crate) mod transfer;
