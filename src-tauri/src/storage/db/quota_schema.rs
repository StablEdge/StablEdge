use super::migration::write_schema_version;
use rusqlite::Connection;

pub fn migrate_v23_to_v24(conn: &Connection) -> rusqlite::Result<()> {
    repair_quota_v24_shape(conn)?;
    write_schema_version(conn, 24)
}

pub(super) fn repair_quota_v24_shape(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS quota_request_ledger (
            request_id TEXT PRIMARY KEY,
            capability TEXT NOT NULL,
            snapshot_revision TEXT NOT NULL,
            created_at INTEGER NOT NULL
        );",
    )?;
    add_column(
        conn,
        "state",
        "ALTER TABLE quota_request_ledger ADD COLUMN state TEXT NOT NULL DEFAULT 'pending'",
    )?;
    add_column(
        conn,
        "payload_hash",
        "ALTER TABLE quota_request_ledger ADD COLUMN payload_hash TEXT NOT NULL DEFAULT ''",
    )?;
    add_column(
        conn,
        "estimated_units",
        "ALTER TABLE quota_request_ledger ADD COLUMN estimated_units INTEGER NOT NULL DEFAULT 1",
    )?;
    add_column(
        conn,
        "actual_units",
        "ALTER TABLE quota_request_ledger ADD COLUMN actual_units INTEGER",
    )?;
    add_column(
        conn,
        "reservation_id",
        "ALTER TABLE quota_request_ledger ADD COLUMN reservation_id TEXT",
    )?;
    add_column(
        conn,
        "response_json",
        "ALTER TABLE quota_request_ledger ADD COLUMN response_json TEXT",
    )?;
    add_column(
        conn,
        "last_error_code",
        "ALTER TABLE quota_request_ledger ADD COLUMN last_error_code TEXT",
    )?;
    add_column(
        conn,
        "updated_at",
        "ALTER TABLE quota_request_ledger ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0",
    )?;
    conn.execute_batch(
        "UPDATE quota_request_ledger SET updated_at=created_at WHERE updated_at=0;
         CREATE INDEX IF NOT EXISTS idx_quota_request_ledger_state
         ON quota_request_ledger(state, updated_at);",
    )?;
    Ok(())
}

pub fn migrate_v24_to_v25(conn: &Connection) -> rusqlite::Result<()> {
    repair_quota_v25_shape(conn)?;
    write_schema_version(conn, 25)
}

pub(super) fn repair_quota_v25_shape(conn: &Connection) -> rusqlite::Result<()> {
    add_column(
        conn,
        "server_snapshot_revision",
        "ALTER TABLE quota_request_ledger ADD COLUMN server_snapshot_revision TEXT",
    )?;
    Ok(())
}

fn add_column(conn: &Connection, column: &str, sql: &str) -> rusqlite::Result<()> {
    let exists: bool = conn.query_row(
        "SELECT COUNT(*) > 0 FROM pragma_table_info('quota_request_ledger') WHERE name=?1",
        [column],
        |row| row.get(0),
    )?;
    if !exists {
        conn.execute_batch(sql)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::db::migration::read_schema_version;

    #[test]
    fn v25_adds_server_snapshot_revision_without_losing_rows() {
        let conn = Connection::open_in_memory().expect("db");
        conn.execute_batch(
            "CREATE TABLE app_meta (key TEXT PRIMARY KEY,value TEXT NOT NULL);
             INSERT INTO app_meta VALUES ('schema_version','24');
             CREATE TABLE quota_request_ledger (
               request_id TEXT PRIMARY KEY,
               capability TEXT NOT NULL,
               snapshot_revision TEXT NOT NULL,
               created_at INTEGER NOT NULL
             );
             INSERT INTO quota_request_ledger VALUES ('req-1','agent.turn.daily','r1',1);",
        )
        .expect("v24 schema");
        migrate_v24_to_v25(&conn).expect("migrate");
        assert_eq!(read_schema_version(&conn).expect("version"), 25);
        let revision: Option<String> = conn
            .query_row(
                "SELECT server_snapshot_revision FROM quota_request_ledger WHERE request_id='req-1'",
                [],
                |row| row.get(0),
            )
            .expect("row preserved");
        assert_eq!(revision, None);
    }
}
