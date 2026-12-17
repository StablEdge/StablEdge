use std::path::PathBuf;

use rusqlite::params;

use crate::storage::db::user_schema::open_user_db;

use super::super::manifest::{GlobalWorkerManifest, GlobalWorkerServiceRecord};
use super::GlobalWorkerManager;

impl GlobalWorkerManager {
    pub fn list(&self) -> Result<Vec<GlobalWorkerServiceRecord>, String> {
        let user_root = self.user_root();
        let conn = open_user_db(&user_root).map_err(|error| error.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT manifest_json, status FROM global_worker_service
                 ORDER BY service_id, api_major, version DESC",
            )
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|error| error.to_string())?;
        rows.map(|row| {
            let (raw, status) = row.map_err(|error| error.to_string())?;
            let manifest = serde_json::from_str(&raw).map_err(|error| error.to_string())?;
            Ok(GlobalWorkerServiceRecord { manifest, status })
        })
        .collect()
    }

    pub fn set_enabled(
        &self,
        service_id: &str,
        version: &str,
        enabled: bool,
    ) -> Result<(), String> {
        let user_root = self.user_root();
        let conn = open_user_db(&user_root).map_err(|error| error.to_string())?;
        if enabled {
            let raw: String = conn
                .query_row(
                    "SELECT manifest_json FROM global_worker_service
                     WHERE service_id=?1 AND version=?2",
                    params![service_id, version],
                    |row| row.get(0),
                )
                .map_err(|_| "GLOBAL_WORKER_NOT_FOUND".to_owned())?;
            let manifest: GlobalWorkerManifest = serde_json::from_str(&raw)
                .map_err(|_| "GLOBAL_WORKER_INVALID_MANIFEST".to_owned())?;
            if manifest.singleton {
                let conflict: i64 = conn
                    .query_row(
                        "SELECT COUNT(*) FROM global_worker_service
                         WHERE service_id=?1 AND version!=?2 AND status='enabled'",
                        params![service_id, version],
                        |row| row.get(0),
                    )
                    .map_err(|error| error.to_string())?;
                if conflict > 0 {
                    return Err("GLOBAL_WORKER_SINGLETON_CONFLICT".to_owned());
                }
            }
        }
        let updated = conn
            .execute(
                "UPDATE global_worker_service SET status=?3, updated_at=?4
                 WHERE service_id=?1 AND version=?2",
                params![
                    service_id,
                    version,
                    if enabled {
                        "enabled"
                    } else {
                        "installed_disabled"
                    },
                    chrono::Utc::now().timestamp_millis()
                ],
            )
            .map_err(|error| error.to_string())?;
        if updated == 0 {
            return Err("GLOBAL_WORKER_NOT_FOUND".to_owned());
        }
        Ok(())
    }

    pub(crate) fn resolve(
        &self,
        service_id: &str,
        api_major: u32,
    ) -> Result<(GlobalWorkerManifest, PathBuf), String> {
        let user_root = self.user_root();
        let conn = open_user_db(&user_root).map_err(|error| error.to_string())?;
        let row = conn.query_row(
            "SELECT manifest_json, package_path FROM global_worker_service
             WHERE service_id=?1 AND api_major=?2 AND status='enabled'
             ORDER BY version DESC LIMIT 1",
            params![service_id, api_major],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        );
        let (raw, path) = row.map_err(|_| "GLOBAL_WORKER_DEPENDENCY_MISSING".to_owned())?;
        let manifest =
            serde_json::from_str(&raw).map_err(|_| "GLOBAL_WORKER_INVALID_MANIFEST".to_owned())?;
        Ok((manifest, PathBuf::from(path)))
    }

    pub(super) fn user_root(&self) -> PathBuf {
        self.account_scope.snapshot().user_root
    }
}
