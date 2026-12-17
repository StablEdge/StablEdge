use rusqlite::{params, OptionalExtension};
use sha2::{Digest, Sha256};
use std::path::Path;

use super::generated_settlement::{
    QuotaSettlement, QuotaSettlementState, SCHEMA_VERSION as SETTLEMENT_SCHEMA_VERSION,
};
use crate::storage::db::open_user_db;

// 登记 pending（含撞锁退避与 `QUOTA_LEDGER_BUSY`）在 quota_begin；这里转出，调用方路径不变。
// 同步入口 `begin_local_request` 只有测试直接用，在 quota/tests.rs 里从 quota_begin 引入。
pub use super::quota_begin::{begin_local_request_async, ledger_error_code};

const MAX_RESPONSE_JSON_BYTES: usize = 2 * 1024;

fn validate_settlement(settlement: &QuotaSettlement) -> Result<(), String> {
    settlement
        .validate()
        .map_err(|field| format!("QUOTA_SETTLEMENT_INVALID: invalid {field}"))?;
    uuid::Uuid::parse_str(&settlement.request_id)
        .map_err(|_| "QUOTA_SETTLEMENT_INVALID: request_id must be UUID".to_string())?;
    let reservation_present = settlement
        .reservation_id
        .as_deref()
        .is_some_and(|value| !value.trim().is_empty());
    let reservation_valid = settlement
        .reservation_id
        .as_deref()
        .is_none_or(|value| !value.trim().is_empty());
    let error_present = settlement
        .error_code
        .as_deref()
        .is_some_and(|value| !value.trim().is_empty());
    let valid = match settlement.state {
        QuotaSettlementState::Reserved | QuotaSettlementState::Released => {
            reservation_present
                && settlement.actual_units.is_none()
                && settlement.error_code.is_none()
        }
        QuotaSettlementState::Committed => {
            reservation_present
                && settlement.actual_units.is_some()
                && settlement.error_code.is_none()
        }
        QuotaSettlementState::Failed => {
            reservation_valid && settlement.actual_units.is_none() && error_present
        }
    };
    if !valid {
        return Err("QUOTA_SETTLEMENT_INVALID: fields do not match state".to_string());
    }
    Ok(())
}

pub fn apply_settlement(
    user_root: &Path,
    expected_request_id: &str,
    settlement: &QuotaSettlement,
) -> Result<(), String> {
    validate_settlement(settlement)?;
    let expected = uuid::Uuid::parse_str(expected_request_id)
        .map_err(|_| "QUOTA_REQUEST_INVALID: expected request_id must be UUID".to_string())?
        .to_string();
    if settlement.request_id != expected {
        return Err(
            "QUOTA_REQUEST_MISMATCH: settlement request_id does not match Host request".to_string(),
        );
    }
    let state = match settlement.state {
        QuotaSettlementState::Reserved => "reserved",
        QuotaSettlementState::Committed => "committed",
        QuotaSettlementState::Released => "released",
        QuotaSettlementState::Failed => "failed",
    };
    let response_json = serde_json::to_string(settlement).map_err(|error| error.to_string())?;
    if response_json.len() > MAX_RESPONSE_JSON_BYTES {
        return Err("QUOTA_SETTLEMENT_INVALID: response summary exceeds size limit".to_string());
    }
    let actual_units = settlement
        .actual_units
        .map(u32::try_from)
        .transpose()
        .map_err(|_| "QUOTA_SETTLEMENT_INVALID: actual_units out of range".to_string())?;
    let conn = open_user_db(user_root).map_err(|error| error.to_string())?;
    let current = conn
        .query_row(
            "SELECT state,reservation_id,actual_units,server_snapshot_revision,
                    response_json,last_error_code
             FROM quota_request_ledger WHERE request_id=?1",
            [&expected],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<u32>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, Option<String>>(5)?,
                ))
            },
        )
        .optional()
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "QUOTA_REQUEST_MISSING: local request not found".to_string())?;
    if current.0 == state {
        let consistent = settlement
            .reservation_id
            .as_deref()
            .is_none_or(|value| current.1.as_deref() == Some(value))
            && actual_units.is_none_or(|value| current.2 == Some(value))
            && current
                .3
                .as_deref()
                .is_none_or(|value| settlement.snapshot_revision == value)
            && settlement
                .error_code
                .as_deref()
                .is_none_or(|value| current.5.as_deref() == Some(value))
            && current
                .4
                .as_deref()
                .is_none_or(|value| value == response_json);
        if !consistent {
            return Err("QUOTA_STATE_CONFLICT: same-state replay changed settlement".to_string());
        }
        if current.4.is_none() {
            conn.execute(
                "UPDATE quota_request_ledger SET response_json=?1,updated_at=?2 WHERE request_id=?3",
                params![response_json, chrono::Utc::now().timestamp_millis(), expected],
            )
            .map_err(|error| error.to_string())?;
        }
        return Ok(());
    }
    let allowed = matches!(
        (current.0.as_str(), state),
        ("pending", "reserved")
            | ("pending", "failed")
            | ("reserved", "committed")
            | ("reserved", "released")
            | ("reserved", "failed")
    );
    if !allowed {
        return Err(format!(
            "QUOTA_STATE_CONFLICT: cannot transition {} -> {state}",
            current.0
        ));
    }
    conn.execute(
        "UPDATE quota_request_ledger SET state=?1,reservation_id=COALESCE(?2,reservation_id),
         actual_units=COALESCE(?3,actual_units),response_json=COALESCE(?4,response_json),
         last_error_code=?5,server_snapshot_revision=?6,updated_at=?7 WHERE request_id=?8",
        params![
            state,
            settlement.reservation_id.as_deref(),
            actual_units,
            response_json,
            settlement.error_code.as_deref(),
            &settlement.snapshot_revision,
            chrono::Utc::now().timestamp_millis(),
            expected
        ],
    )
    .map(|_| ())
    .map_err(|error| error.to_string())
}

pub fn consume_sidecar_settlement_event(
    user_root: &Path,
    expected_request_id: &str,
    event: &serde_json::Value,
) -> Result<bool, String> {
    if event.get("type").and_then(serde_json::Value::as_str) != Some("quota_settlement") {
        return Ok(false);
    }
    let payload = event
        .get("settlement")
        .cloned()
        .ok_or_else(|| "QUOTA_SETTLEMENT_INVALID: missing settlement".to_string())?;
    let settlement: QuotaSettlement = serde_json::from_value(payload)
        .map_err(|error| format!("QUOTA_SETTLEMENT_INVALID: {error}"))?;
    if settlement.schema_version != SETTLEMENT_SCHEMA_VERSION {
        return Err("QUOTA_SETTLEMENT_INVALID: unsupported schema version".to_string());
    }
    apply_settlement(user_root, expected_request_id, &settlement)?;
    Ok(true)
}

pub(super) fn payload_hash(
    capability: &str,
    invocation_kind: &str,
    estimated_units: u32,
) -> String {
    let payload = format!("{capability}\0{invocation_kind}\0{estimated_units}");
    format!("{:x}", Sha256::digest(payload.as_bytes()))
}

#[cfg(test)]
#[path = "quota/tests.rs"]
mod tests;
