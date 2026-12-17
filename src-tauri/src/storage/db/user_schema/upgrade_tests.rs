//! 升级样本矩阵：以迁移链前缀构造真实历史 `user.db`，按历史列集写入数据并保留未
//! checkpoint 的 WAL（模拟旧版本未正常退出后被覆盖安装），再走启动只读预检与正式迁移。

use super::super::migration::read_schema_version;
use super::*;
use std::collections::BTreeMap;
use tempfile::tempdir;

#[derive(serde::Deserialize)]
struct UpgradeFixture {
    fixture_version: u32,
    source_app_version: String,
    user_schema_version: u32,
    auth_tenant_id: String,
    principal_key: String,
    workspace_count: usize,
    thread_count: usize,
    memory_count: usize,
}

fn load_fixtures() -> Vec<UpgradeFixture> {
    let fixture_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/fixtures/upgrade");
    let mut fixtures = std::fs::read_dir(&fixture_dir)
        .unwrap()
        .filter_map(Result::ok)
        .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "json"))
        .map(|entry| {
            let raw = std::fs::read_to_string(entry.path()).unwrap();
            serde_json::from_str::<UpgradeFixture>(&raw).unwrap()
        })
        .collect::<Vec<_>>();
    fixtures.sort_by_key(|fixture| fixture.user_schema_version);
    fixtures
}

fn expected_owner(fixture: &UpgradeFixture, thread_index: usize) -> String {
    format!("workspace-{}", thread_index % fixture.workspace_count)
}

/// 只使用 v34 之前已存在的列写入，保证样本不依赖新 schema。
fn seed_historical_rows(conn: &Connection, fixture: &UpgradeFixture, root: &Path) {
    for index in 0..fixture.workspace_count {
        let uuid = format!("workspace-{index}");
        conn.execute(
            "INSERT INTO workspace (uuid, path, name, created_at, last_opened_at)
             VALUES (?1, ?2, ?3, '2025-01-01T00:00:00Z', '2025-01-01T00:00:00Z')",
            params![uuid, root.join(&uuid).to_string_lossy(), uuid],
        )
        .unwrap();
    }
    for index in 0..fixture.thread_count {
        let thread_id = format!("thread-{index}");
        let owner = expected_owner(fixture, index);
        conn.execute(
            "INSERT INTO thread (id, title, meta_json, created_at, updated_at, workspace_uuid)
             VALUES (?1, ?2, '{}', 1, '1', ?3)",
            params![thread_id, format!("Thread {index}"), owner],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO workspace_thread (workspace_uuid, thread_id) VALUES (?1, ?2)",
            params![owner, thread_id],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO segment (id, thread_id, content_json, created_at)
             VALUES (?1, ?2, '[]', '1')",
            params![format!("segment-{index}"), thread_id],
        )
        .unwrap();
    }
    for index in 0..fixture.memory_count {
        let id = format!("memory-{index}");
        let text = format!("upgrade fixture memory {index}");
        conn.execute(
            "INSERT INTO memory_entry (id, scope, workspace_uuid, text, created_at)
             VALUES (?1, 'global', NULL, ?2, 1)",
            params![id, text],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO memory_entry_fts (id, text, tags) VALUES (?1, ?2, '')",
            params![id, text],
        )
        .unwrap();
    }
}

/// 在历史进程仍持有连接时复制主库与 WAL，得到含未 checkpoint 事务的历史目录。
fn build_dirty_historical_user_root(fixture: &UpgradeFixture) -> tempfile::TempDir {
    let staging = tempdir().unwrap();
    let staging_db = staging.path().join(super::super::constants::USER_DB_FILE);
    let conn = Connection::open(&staging_db).unwrap();
    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;")
        .unwrap();
    migrate_user_db(&conn, 0, fixture.user_schema_version).unwrap();
    assert_eq!(
        read_schema_version(&conn).unwrap(),
        fixture.user_schema_version,
        "migration prefix must stop at the historical schema"
    );
    seed_historical_rows(&conn, fixture, staging.path());

    let installed = tempdir().unwrap();
    let installed_db = installed.path().join(super::super::constants::USER_DB_FILE);
    std::fs::copy(&staging_db, &installed_db).unwrap();
    let wal = staging_db.with_file_name(format!("{}-wal", super::super::constants::USER_DB_FILE));
    assert!(wal.exists(), "fixture must carry an unflushed WAL");
    std::fs::copy(
        &wal,
        installed_db.with_file_name(format!("{}-wal", super::super::constants::USER_DB_FILE)),
    )
    .unwrap();
    drop(conn);
    installed
}

fn owners(conn: &Connection) -> BTreeMap<String, String> {
    let mut statement = conn
        .prepare("SELECT id, workspace_uuid FROM thread ORDER BY id")
        .unwrap();
    statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

fn count(conn: &Connection, sql: &str) -> usize {
    conn.query_row(sql, [], |row| row.get(0)).unwrap()
}

/// v50 门禁：经验记忆都有标题且可按标题检索，各范围深刻记忆不超额度，每条都有迁移审计。
fn assert_memory_layering(conn: &Connection, label: &str) {
    use crate::recall::generated_memory_contract::{
        MEMORY_DEEP_MAX_ENTRIES_PER_SCOPE, MEMORY_DEEP_MAX_TOTAL_CHARS_PER_SCOPE,
    };
    let live = "FROM memory_entry WHERE deleted_at IS NULL";
    let experience = count(
        conn,
        &format!("SELECT COUNT(*) {live} AND kind='experience'"),
    );
    assert_eq!(
        count(
            conn,
            &format!("SELECT COUNT(*) {live} AND kind='experience' AND title=''")
        ),
        0,
        "{label}: experience titles"
    );
    assert_eq!(
        count(
            conn,
            "SELECT COUNT(*) FROM memory_entry_fts f JOIN memory_entry m ON m.id=f.id \
             WHERE memory_entry_fts MATCH 'title:fixture' AND m.kind='experience'"
        ),
        experience,
        "{label}: FTS title index"
    );
    let mut statement = conn
        .prepare(&format!(
            "SELECT COUNT(*), COALESCE(SUM(length(text)), 0) {live} AND kind='deep' \
             GROUP BY scope, workspace_uuid"
        ))
        .unwrap();
    for usage in statement
        .query_map([], |row| {
            Ok((row.get::<_, usize>(0)?, row.get::<_, usize>(1)?))
        })
        .unwrap()
    {
        let (entries, chars) = usage.unwrap();
        assert!(
            entries <= MEMORY_DEEP_MAX_ENTRIES_PER_SCOPE
                && chars <= MEMORY_DEEP_MAX_TOTAL_CHARS_PER_SCOPE,
            "{label}: deep budget {entries} entries / {chars} chars"
        );
    }
    assert_eq!(
        count(
            conn,
            &format!(
                "SELECT COUNT(*) {live} AND id NOT IN \
                 (SELECT entry_id FROM memory_entry_audit WHERE action='migrate')"
            )
        ),
        0,
        "{label}: migrate audit per entry"
    );
}

#[test]
fn upgrade_fixture_matrix_preserves_counts_and_workspace_ownership() {
    let fixtures = load_fixtures();
    assert!(fixtures.len() >= 3);

    for fixture in fixtures {
        assert_eq!(fixture.fixture_version, 1);
        assert!(!fixture.auth_tenant_id.is_empty());
        assert!(fixture.principal_key.starts_with("p2_"));
        assert!(fixture.workspace_count > 0);
        assert!(fixture.user_schema_version < USER_SCHEMA_VERSION);
        let label = format!(
            "{} (schema {})",
            fixture.source_app_version, fixture.user_schema_version
        );
        let user_root = build_dirty_historical_user_root(&fixture);
        let config_dir = tempdir().unwrap();

        let probes = crate::storage::format_version::probe_persisted_formats(
            config_dir.path(),
            user_root.path(),
        )
        .unwrap_or_else(|error| panic!("{label}: launch preflight failed: {error}"));
        let primary = probes
            .iter()
            .find(|probe| probe.domain_id == "user.primary_db")
            .unwrap();
        assert_eq!(primary.observed_version, Some(fixture.user_schema_version));

        let migrated = open_user_db(user_root.path())
            .unwrap_or_else(|error| panic!("{label}: upgrade failed: {error}"));
        assert_eq!(read_schema_version(&migrated).unwrap(), USER_SCHEMA_VERSION);
        assert_eq!(
            count(&migrated, "SELECT COUNT(*) FROM workspace"),
            fixture.workspace_count,
            "{label}: workspace count"
        );
        assert_eq!(
            count(&migrated, "SELECT COUNT(*) FROM thread"),
            fixture.thread_count,
            "{label}: thread count"
        );
        for index in 0..fixture.thread_count {
            let content =
                crate::storage::db::thread_content::read(&migrated, &format!("thread-{index}"))
                    .unwrap();
            assert!(
                content.is_none_or(|json| json == "[]"),
                "{label}: thread-{index} content"
            );
        }
        assert_eq!(
            count(&migrated, "SELECT COUNT(*) FROM segment"),
            0,
            "{label}: legacy blobs converted to rows"
        );
        assert_eq!(
            count(&migrated, "SELECT COUNT(*) FROM workspace_thread"),
            fixture.thread_count,
            "{label}: workspace/thread links"
        );
        assert_eq!(
            count(&migrated, "SELECT COUNT(*) FROM memory_entry"),
            fixture.memory_count,
            "{label}: memory count"
        );
        assert_eq!(
            count(
                &migrated,
                "SELECT COUNT(*) FROM memory_entry_fts WHERE memory_entry_fts MATCH 'fixture'"
            ),
            fixture.memory_count,
            "{label}: memory FTS index"
        );
        assert_memory_layering(&migrated, &label);
        let expected = (0..fixture.thread_count)
            .map(|index| (format!("thread-{index}"), expected_owner(&fixture, index)))
            .collect::<BTreeMap<_, _>>();
        assert_eq!(owners(&migrated), expected, "{label}: thread ownership");
        drop(migrated);

        crate::storage::format_version::probe_persisted_formats(
            config_dir.path(),
            user_root.path(),
        )
        .unwrap_or_else(|error| panic!("{label}: post-upgrade integrity failed: {error}"));
    }
}
