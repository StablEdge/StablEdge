//! 用户数据存储域静态注册表。
//!
//! S0 阶段只冻结协议和清册；运行时恢复、合并与 Reset 在后续批次按此表实现。

#[path = "registry_compact.rs"]
mod registry;
mod types;

pub use registry::{STORAGE_DOMAINS, STORAGE_DOMAIN_REGISTRY_VERSION};
#[allow(unused_imports)]
pub use types::{
    AdapterKind, ConflictPolicy, Lifecycle, MergeStrategy, RollbackStrategy, ScanStrategy,
    ScopeKind, SnapshotStrategy, StorageDomainDefinition,
};

#[cfg(test)]
#[path = "registry_tests.rs"]
mod tests;
