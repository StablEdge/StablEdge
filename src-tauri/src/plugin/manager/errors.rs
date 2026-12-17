use super::RpcError;

pub(super) fn permanent(code: &str, message: &str) -> RpcError {
    super::super::protocol::permanent(code, message)
}

pub(super) fn transient(code: &str, message: &str) -> RpcError {
    super::super::protocol::transient(code, message)
}

pub(super) fn db_error(_: rusqlite::Error) -> RpcError {
    transient("PLUGIN_RUNTIME_FAILED", "plugin registry operation failed")
}
