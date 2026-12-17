use super::migration::write_schema_version;
use rusqlite::Connection;

pub const TABLE_CREDENTIAL_REGISTRY: &str = "credential_registry";
pub const INDEX_CREDENTIAL_REGISTRY_SCOPE_STATE: &str = "idx_credential_registry_scope_state";

pub(super) fn migrate_v47_to_v48(conn: &Connection) -> rusqlite::Result<()> {
    let transaction = conn.unchecked_transaction()?;
    transaction.execute_batch(
        r"
CREATE TABLE IF NOT EXISTS credential_registry (
    auth_tenant_id       TEXT NOT NULL,
    principal_key        TEXT NOT NULL,
    credential_kind      TEXT NOT NULL,
    resource_id          TEXT NOT NULL,
    slot                 TEXT NOT NULL,
    keyring_key          TEXT NOT NULL UNIQUE,
    state                TEXT NOT NULL CHECK (
        state IN ('active', 'delete_pending', 'needs_reauth')
    ),
    legacy_key           TEXT,
    migrated_at_ms       INTEGER,
    verified_at_ms       INTEGER,
    delete_after_version TEXT,
    last_error_code      TEXT,
    updated_at_ms        INTEGER NOT NULL,
    PRIMARY KEY (
        auth_tenant_id, principal_key, credential_kind, resource_id, slot
    )
);
CREATE INDEX IF NOT EXISTS idx_credential_registry_scope_state
ON credential_registry(auth_tenant_id, principal_key, state);
",
    )?;
    write_schema_version(&transaction, 48)?;
    transaction.commit()
}
