use super::super::quota_begin::begin_local_request;
use super::*;

#[derive(Debug, Clone, PartialEq, Eq)]
struct QuotaLedgerEntry {
    request_id: String,
    capability: String,
    snapshot_revision: String,
    state: String,
    estimated_units: u32,
    actual_units: Option<u32>,
    reservation_id: Option<String>,
    server_snapshot_revision: Option<String>,
    response_json: Option<String>,
    last_error_code: Option<String>,
    created_at: i64,
    updated_at: i64,
}

fn get_entry(user_root: &Path, request_id: &str) -> Result<Option<QuotaLedgerEntry>, String> {
    let conn = open_user_db(user_root).map_err(|error| error.to_string())?;
    conn.query_row(
        "SELECT request_id,capability,snapshot_revision,state,estimated_units,actual_units,
                reservation_id,server_snapshot_revision,response_json,last_error_code,
                created_at,updated_at
         FROM quota_request_ledger WHERE request_id=?1",
        [request_id],
        row_to_entry,
    )
    .optional()
    .map_err(|error| error.to_string())
}

fn list_pending(user_root: &Path) -> Result<Vec<QuotaLedgerEntry>, String> {
    let conn = open_user_db(user_root).map_err(|error| error.to_string())?;
    let mut statement = conn
        .prepare(
            "SELECT request_id,capability,snapshot_revision,state,estimated_units,actual_units,
                    reservation_id,server_snapshot_revision,response_json,last_error_code,
                    created_at,updated_at
             FROM quota_request_ledger WHERE state IN ('pending','reserved')
             ORDER BY updated_at ASC,request_id ASC",
        )
        .map_err(|error| error.to_string())?;
    let entries = statement
        .query_map([], row_to_entry)
        .map_err(|error| error.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())?;
    Ok(entries)
}

fn row_to_entry(row: &rusqlite::Row<'_>) -> rusqlite::Result<QuotaLedgerEntry> {
    Ok(QuotaLedgerEntry {
        request_id: row.get(0)?,
        capability: row.get(1)?,
        snapshot_revision: row.get(2)?,
        state: row.get(3)?,
        estimated_units: row.get(4)?,
        actual_units: row.get(5)?,
        reservation_id: row.get(6)?,
        server_snapshot_revision: row.get(7)?,
        response_json: row.get(8)?,
        last_error_code: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
    })
}

const REQUEST_ID: &str = "d578f96f-f18f-4a02-b39d-e05bdfdbec9a";

fn fixture(name: &str) -> QuotaSettlement {
    let raw = match name {
        "reserved" => include_str!(
            "../../../../docs/跨仓协作/fixtures/governance-v1/quota-settlement-reserved.json"
        ),
        "committed" => include_str!(
            "../../../../docs/跨仓协作/fixtures/governance-v1/quota-settlement-committed.json"
        ),
        "released" => include_str!(
            "../../../../docs/跨仓协作/fixtures/governance-v1/quota-settlement-released.json"
        ),
        "failed" => include_str!(
            "../../../../docs/跨仓协作/fixtures/governance-v1/quota-settlement-failed.json"
        ),
        _ => panic!("unknown fixture"),
    };
    serde_json::from_str(raw).expect("fixture contract")
}

fn begin(root: &Path) {
    begin_local_request(
        root,
        REQUEST_ID,
        "agent.turn.daily",
        "agent_turn",
        1,
        "rev-fixture-42",
    )
    .expect("begin");
}

#[test]
fn fixture_gate_and_terminal_state_machine() {
    for raw in [
        include_str!("../../../../docs/跨仓协作/fixtures/governance-v1/reserve-request.json"),
        include_str!("../../../../docs/跨仓协作/fixtures/governance-v1/reserve-response.json"),
        include_str!("../../../../docs/跨仓协作/fixtures/governance-v1/quota-error.json"),
    ] {
        let value: serde_json::Value = serde_json::from_str(raw).expect("shared fixture JSON");
        let serialized = value.to_string();
        assert!(!serialized.contains("token"));
        assert!(serialized.contains(REQUEST_ID));
    }
    let root = tempfile::tempdir().expect("root");
    begin(root.path());
    assert!(!begin_local_request(
        root.path(),
        REQUEST_ID,
        "agent.turn.daily",
        "agent_turn",
        1,
        "rev-fixture-42"
    )
    .expect("duplicate"));
    assert!(begin_local_request(
        root.path(),
        REQUEST_ID,
        "agent.turn.daily",
        "agent_turn",
        2,
        "rev-fixture-42"
    )
    .expect_err("payload conflict")
    .starts_with("IDEMPOTENCY_KEY_REUSED"));
    let event = serde_json::json!({
        "type": "quota_settlement",
        "settlement": fixture("reserved")
    });
    assert!(
        consume_sidecar_settlement_event(root.path(), REQUEST_ID, &event).expect("consume reserve")
    );
    apply_settlement(root.path(), REQUEST_ID, &fixture("committed")).expect("commit");
    assert!(
        apply_settlement(root.path(), REQUEST_ID, &fixture("released"))
            .expect_err("terminal conflict")
            .starts_with("QUOTA_STATE_CONFLICT")
    );
    let entry = get_entry(root.path(), REQUEST_ID)
        .expect("read")
        .expect("entry");
    assert_eq!(entry.state, "committed");
    assert_eq!(
        entry.server_snapshot_revision.as_deref(),
        Some("rev-fixture-44")
    );
    assert!(list_pending(root.path()).expect("pending").is_empty());
}

#[test]
fn same_state_replay_repairs_missing_summary_but_rejects_conflict() {
    let root = tempfile::tempdir().expect("root");
    begin(root.path());
    let settlement = fixture("reserved");
    apply_settlement(root.path(), REQUEST_ID, &settlement).expect("reserve");
    let conn = open_user_db(root.path()).expect("db");
    conn.execute(
        "UPDATE quota_request_ledger SET response_json=NULL WHERE request_id=?1",
        [REQUEST_ID],
    )
    .expect("simulate interrupted summary write");
    apply_settlement(root.path(), REQUEST_ID, &settlement).expect("repair");
    assert!(get_entry(root.path(), REQUEST_ID)
        .expect("read")
        .expect("entry")
        .response_json
        .is_some());

    let mut changed = settlement;
    changed.snapshot_revision = "rev-conflict".to_string();
    assert!(apply_settlement(root.path(), REQUEST_ID, &changed)
        .expect_err("same-state conflict")
        .starts_with("QUOTA_STATE_CONFLICT"));
}

#[test]
fn rejects_mismatch_unknown_state_and_invalid_combinations() {
    let root = tempfile::tempdir().expect("root");
    begin(root.path());
    let mut mismatch = fixture("reserved");
    mismatch.request_id = uuid::Uuid::new_v4().to_string();
    assert!(apply_settlement(root.path(), REQUEST_ID, &mismatch)
        .expect_err("mismatch")
        .starts_with("QUOTA_REQUEST_MISMATCH"));

    let unknown = serde_json::json!({
        "type": "quota_settlement",
        "settlement": {
            "schema_version": 1,
            "request_id": REQUEST_ID,
            "state": "unknown",
            "reservation_id": null,
            "actual_units": null,
            "snapshot_revision": "r1",
            "error_code": null
        }
    });
    assert!(
        consume_sidecar_settlement_event(root.path(), REQUEST_ID, &unknown)
            .expect_err("unknown state")
            .starts_with("QUOTA_SETTLEMENT_INVALID")
    );

    let mut invalid = fixture("committed");
    invalid.actual_units = None;
    assert!(apply_settlement(root.path(), REQUEST_ID, &invalid)
        .expect_err("invalid combination")
        .starts_with("QUOTA_SETTLEMENT_INVALID"));
    let mut empty_error = fixture("reserved");
    empty_error.error_code = Some(String::new());
    assert!(apply_settlement(root.path(), REQUEST_ID, &empty_error)
        .expect_err("empty optional field")
        .starts_with("QUOTA_SETTLEMENT_INVALID"));
    assert_eq!(
        get_entry(root.path(), REQUEST_ID)
            .expect("read")
            .expect("entry")
            .state,
        "pending"
    );
}

#[test]
fn pending_rows_survive_reopen_for_reconciliation() {
    let root = tempfile::tempdir().expect("root");
    begin(root.path());
    drop(open_user_db(root.path()).expect("first open"));
    let pending = list_pending(root.path()).expect("reopen pending");
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].request_id, REQUEST_ID);
}

#[test]
fn failed_replay_after_reservation_is_idempotent() {
    let root = tempfile::tempdir().expect("root");
    begin(root.path());
    apply_settlement(root.path(), REQUEST_ID, &fixture("reserved")).expect("reserve");
    let failed = fixture("failed");
    apply_settlement(root.path(), REQUEST_ID, &failed).expect("fail");
    apply_settlement(root.path(), REQUEST_ID, &failed).expect("replay fail");
}

#[test]
fn enterprise_quota_event_is_not_consumed_as_host_settlement() {
    let root = tempfile::tempdir().expect("root");
    begin(root.path());
    let event = serde_json::json!({
        "type": "enterprise_quota",
        "quota": {
            "yyyymm": 202608,
            "budget": "200.00000000",
            "used": "85.62000000",
            "remaining": "114.38000000",
            "unlimited": false,
            "source": "department"
        }
    });
    assert!(
        !consume_sidecar_settlement_event(root.path(), REQUEST_ID, &event)
            .expect("enterprise quota is not a host settlement")
    );
    let pending = list_pending(root.path()).expect("pending");
    assert_eq!(pending[0].state, "pending");
}
