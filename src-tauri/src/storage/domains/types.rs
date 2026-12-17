//! 静态存储域协议。这里只描述数据，不执行迁移、恢复或删除。
#![allow(dead_code)] // S0 先冻结全量元数据，后续恢复/Reset 分批消费各字段。

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScopeKind {
    Machine,
    TenantUser,
    Keyring,
    Frontend,
    External,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AdapterKind {
    MachineRouting,
    Sqlite,
    Directory,
    JsonFile,
    Keyring,
    FrontendStorage,
    ExternalReference,
    Composite,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lifecycle {
    Active,
    Legacy,
    Planned,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScanStrategy {
    ReadOnlySqlite,
    FilesystemMetadata,
    ExistenceOnly,
    FrontendManifest,
    ExternalReference,
    Composite,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SnapshotStrategy {
    CopyFile,
    CopyTree,
    MetadataOnly,
    Unsupported,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MergeStrategy {
    None,
    SqliteByDomain,
    FilesystemByDomain,
    ReferenceOnly,
    Composite,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConflictPolicy {
    Refuse,
    Manual,
    KeepTarget,
    NotApplicable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RollbackStrategy {
    PreserveSource,
    RestoreSnapshot,
    DeleteRecreated,
    NotApplicable,
}

#[derive(Debug, Clone, Copy)]
pub struct StorageDomainDefinition {
    pub id: &'static str,
    pub owner: &'static str,
    pub scope: ScopeKind,
    pub adapter: AdapterKind,
    pub location: &'static str,
    pub conflict_key: &'static str,
    pub dependencies: &'static [&'static str],
    pub credential_dependency: Option<&'static str>,
    pub scan: ScanStrategy,
    pub snapshot: SnapshotStrategy,
    pub merge: MergeStrategy,
    pub conflict: ConflictPolicy,
    pub rollback: RollbackStrategy,
    pub reset_behavior: &'static str,
    pub rebuildable: bool,
    pub sensitive: bool,
    pub lifecycle: Lifecycle,
}
