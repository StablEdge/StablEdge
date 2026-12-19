//! 最终产物记录领域：Host 校验、SQLite 真源、旧 manifest 幂等导入。

pub mod constants;
mod error;
mod manifest;
mod recent;
mod repository;
mod service;
mod types;

pub use error::AgentOutputError;
pub use recent::AgentOutputRecentQuery;
pub use service::AgentOutputService;
pub use types::{
    AgentOutputCursor, AgentOutputDeleteResult, AgentOutputRecentPage, AgentOutputRecordRequest,
    AgentOutputRow,
};

#[cfg(test)]
mod recent_tests;
#[cfg(test)]
mod record_scope_tests;
#[cfg(test)]
mod tests;
