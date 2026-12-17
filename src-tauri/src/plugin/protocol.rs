pub use super::constants::{MAX_RPC_FRAME_BYTES as MAX_FRAME_BYTES, RPC_TIMEOUT_SECS};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RpcRequest {
    pub jsonrpc: RpcVersion,
    pub id: String,
    pub method: String,
    pub params: RpcPayload,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RpcResponse {
    pub jsonrpc: RpcVersion,
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<RpcPayload>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<RpcError>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", content = "data", rename_all = "snake_case")]
pub enum RpcPayload {
    Health {
        handshake_token: String,
    },
    ValidateSource {
        source_id: String,
    },
    Scan {
        source_id: String,
        cursor: Option<String>,
        limit: u32,
    },
    Cancel {
        request_id: String,
    },
    FsList {
        source_id: String,
        relative_path: String,
    },
    FsRead {
        source_id: String,
        relative_path: String,
        max_bytes: u64,
    },
    FsStat {
        source_id: String,
        relative_path: String,
    },
    FsEntries {
        entries: Vec<FsEntry>,
    },
    FsContent {
        relative_path: String,
        content: String,
    },
    FsMetadata {
        entry: FsEntry,
    },
    ScanResult(ScanResult),
    HealthResult {
        protocol_version: String,
    },
    Ack,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FsEntry {
    pub relative_path: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified_at: i64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub enum RpcVersion {
    #[serde(rename = "2.0")]
    V2,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RpcError {
    pub code: String,
    pub message: String,
    pub tier: ErrorTier,
    pub retryable: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorTier {
    Transient,
    Permanent,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DocumentChange {
    Upsert {
        document_id: String,
        relative_path: String,
        content: String,
        content_hash: String,
        modified_at: i64,
        title: Option<String>,
        headings: Vec<String>,
        tags: Vec<String>,
    },
    Delete {
        document_id: String,
        relative_path: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct KnowledgeEdge {
    pub source_document_id: String,
    pub target: String,
    pub relation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct ScanResult {
    pub changes: Vec<DocumentChange>,
    pub edges: Vec<KnowledgeEdge>,
    pub cursor: String,
    pub has_more: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct PluginLifecycleEvent {
    pub plugin_id: String,
    pub status: String,
    pub code: Option<String>,
}

pub type LifecycleEmitter = std::sync::Arc<dyn Fn(PluginLifecycleEvent) + Send + Sync>;

pub fn permanent(code: &str, message: &str) -> RpcError {
    RpcError {
        code: code.to_owned(),
        message: message.to_owned(),
        tier: ErrorTier::Permanent,
        retryable: false,
    }
}

pub fn transient(code: &str, message: &str) -> RpcError {
    RpcError {
        code: code.to_owned(),
        message: message.to_owned(),
        tier: ErrorTier::Transient,
        retryable: true,
    }
}
