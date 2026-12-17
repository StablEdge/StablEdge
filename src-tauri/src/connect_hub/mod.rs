//! 连接与账号中心：把分散在三处的账号和凭据汇成一份只读总览。
//!
//! 中心**不新建凭据存储**，自己也没有写操作。凭据仍在各自原来的地方，写操作仍走各自现有的命令：
//!
//! | 内容 | 存在哪 | 这里怎么来 |
//! |---|---|---|
//! | 代码托管账号 | 账号索引 + Keyring（`forge::store`） | [`forge_view`] 逐个转成身份 |
//! | 飞书项目插件凭据 | 任务同步保险箱（`issues::sync::credentials`） | `issues::platform::adapters::connect_task_view`（团队版） |
//! | 任务同步、接单各指向哪、用的是谁 | `issue_sync_binding`、接单设置 | 同上；飞书接收在 [`task_view`] |
//! | IM 渠道账号 | 渠道配置 + Keyring（`channel`） | 宿主这边不读；前端从远端控制的状态补到对应卡片 |
//!
//! [`catalog`] 是平台目录（静态表），[`service::overview`] 汇总，命令入口在 `commands/connect_hub.rs`。
//! 返回的任何字段都不含令牌或密钥。
//!
//! GitHub 的任务同步和接单只认代码托管账号（Q-159）：任务同步保险箱里早期单独存的 GitHub 令牌
//! 不读、不列、也不删，中心里没有它的入口。

pub mod catalog;
pub mod constants;
pub mod forge_view;
pub mod service;
pub mod task_view;
pub mod types;

#[cfg(test)]
mod tests;
