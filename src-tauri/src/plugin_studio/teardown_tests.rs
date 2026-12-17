//! 预览统一清理：四个入口都收干净保留 id 的痕迹，且不动同 id 的正式插件。

use std::path::{Path, PathBuf};
use std::sync::Arc;

use super::preview_tests::Fixture;
use super::service::StudioPreviewSession;
use super::teardown::teardown;
use crate::plugin::layout::{self, STUDIO_PREVIEW_PLUGIN_ID};
use crate::plugin::manifest::PluginManifest;
use crate::plugin::registry::STATUS_ENABLED;
use crate::plugin::workspace::PreviewBinding;
use crate::storage::db::user_schema::open_user_db;

const FORMAL_ID: &str = "com.example.studio-preview";
const SEEDED_BLOB: &str = "seeded";

fn project_manifest(fixture: &Fixture) -> PluginManifest {
    let path = fixture.project.path().join(layout::MANIFEST_FILE);
    let bytes = std::fs::read(path).expect("read");
    serde_json::from_slice(&bytes).expect("manifest")
}

pub(super) fn data_root(fixture: &Fixture) -> PathBuf {
    fixture.workspace.preview_data_root()
}

pub(super) fn count(fixture: &Fixture, table: &str, plugin_id: &str) -> i64 {
    let conn = open_user_db(fixture.user_root.path()).expect("db");
    conn.query_row(
        &format!("SELECT COUNT(*) FROM {table} WHERE plugin_id=?1"),
        [plugin_id],
        |row| row.get(0),
    )
    .expect("count")
}

fn seed_blob(fixture: &Fixture, plugin_id: &str) -> PathBuf {
    let dir = data_root(fixture).join(plugin_id).join(layout::BLOBS_DIR);
    std::fs::create_dir_all(&dir).expect("blob dir");
    std::fs::write(dir.join(SEEDED_BLOB), b"blob").expect("blob");
    dir.join(SEEDED_BLOB)
}

/// 预览已启动（锚点在）后，给保留 id 与同名正式插件各写一份数据。
pub(super) fn seed(fixture: &Fixture) {
    let formal = project_manifest(fixture);
    fixture
        .registry()
        .upsert(&formal, "local", STATUS_ENABLED, "hash", &[])
        .expect("formal row");
    let conn = open_user_db(fixture.user_root.path()).expect("db");
    for plugin_id in [STUDIO_PREVIEW_PLUGIN_ID, FORMAL_ID] {
        conn.execute(
            "INSERT INTO plugin_kv(plugin_id,workspace_id,key,value_json,size_bytes,updated_at) \
             VALUES(?1,'main','k','1',1,1)",
            [plugin_id],
        )
        .expect("kv");
        conn.execute(
            "INSERT INTO plugin_worker_grant(plugin_id,worker_id,permission,scope_id,policy,\
             granted,granted_at) VALUES(?1,'host','net.fetch','','sandbox',1,1)",
            [plugin_id],
        )
        .expect("worker grant");
        conn.execute(
            "INSERT INTO plugin_worker_audit(audit_id,request_id,plugin_id,layer,method,policy,\
             status,duration_ms,created_at) VALUES(?1,'r',?2,'host','m','sandbox','ok',0,1)",
            [format!("audit-{plugin_id}"), plugin_id.to_string()],
        )
        .expect("audit");
        seed_blob(fixture, plugin_id);
    }
}

pub(super) fn assert_cleaned(fixture: &Fixture, session: &StudioPreviewSession) {
    for table in ["plugin_kv", "plugin_worker_grant", "plugin_worker_audit"] {
        assert_eq!(
            count(fixture, table, STUDIO_PREVIEW_PLUGIN_ID),
            0,
            "{table}"
        );
    }
    let anchor = fixture
        .registry()
        .get(STUDIO_PREVIEW_PLUGIN_ID)
        .expect("get");
    assert!(anchor.is_none(), "锚点行应被删除");
    assert!(!data_root(fixture).join(STUDIO_PREVIEW_PLUGIN_ID).exists());
    assert!(!Path::new(&session.epoch_root).exists());
}

pub(super) fn assert_formal_intact(fixture: &Fixture) {
    for table in ["plugin_kv", "plugin_worker_grant", "plugin_worker_audit"] {
        assert_eq!(count(fixture, table, FORMAL_ID), 1, "{table}");
    }
    let formal = fixture.registry().get(FORMAL_ID).expect("get");
    assert_eq!(formal.expect("formal row").status, STATUS_ENABLED);
    let blob = data_root(fixture)
        .join(FORMAL_ID)
        .join(layout::BLOBS_DIR)
        .join(SEEDED_BLOB);
    assert!(blob.is_file());
    assert!(fixture.project.path().join(layout::MANIFEST_FILE).is_file());
}

async fn started() -> (Fixture, StudioPreviewSession) {
    let fixture = Fixture::new().await;
    let session = fixture.start().await.expect("start preview");
    seed(&fixture);
    (fixture, session)
}

#[tokio::test]
async fn stop_preview_cleans_everything_and_is_idempotent() {
    let (fixture, session) = started().await;
    assert!(fixture.service.stop_preview().await.expect("stop"));
    assert_cleaned(&fixture, &session);
    assert_formal_intact(&fixture);

    assert!(!fixture.service.stop_preview().await.expect("stop again"));
    let user_root = fixture.user_root.path();
    teardown(user_root, &data_root(&fixture), None).expect("repeat teardown");
    assert_formal_intact(&fixture);
}

#[tokio::test]
async fn revoke_cleans_the_preview() {
    let (fixture, session) = started().await;
    assert!(fixture.service.revoke().await);
    assert_cleaned(&fixture, &session);
    assert_formal_intact(&fixture);
}

#[tokio::test]
async fn reopening_the_studio_cleans_the_preview() {
    let (fixture, session) = started().await;
    let canonical = std::fs::canonicalize(fixture.project.path()).expect("canonical");
    fixture.service.open(canonical).await;
    assert_cleaned(&fixture, &session);
    assert_formal_intact(&fixture);
}

#[tokio::test]
async fn replacing_the_preview_cleans_the_previous_one() {
    let (fixture, session) = started().await;
    let mut next = session.clone();
    next.epoch = "next".into();
    let binding = Arc::new(PreviewBinding::new(
        project_manifest(&fixture),
        PathBuf::from(&session.epoch_root),
        fixture.user_root.path().to_path_buf(),
        data_root(&fixture),
    ));
    fixture.service.set_preview(next, binding).await;
    assert_cleaned(&fixture, &session);
    assert_formal_intact(&fixture);
}

/// 新一次启动先收掉上一次：旧 epoch 被删，锚点仍在（属于新预览）。
#[tokio::test]
async fn restarting_cleans_the_previous_epoch_but_keeps_the_new_anchor() {
    let (fixture, first) = started().await;
    let second = fixture.start().await.expect("restart");
    assert!(!Path::new(&first.epoch_root).exists());
    assert!(Path::new(&second.epoch_root).exists());
    assert_eq!(count(&fixture, "plugin_kv", STUDIO_PREVIEW_PLUGIN_ID), 0);
    let anchor = fixture
        .registry()
        .get(STUDIO_PREVIEW_PLUGIN_ID)
        .expect("get");
    assert!(anchor.is_some());
    assert_formal_intact(&fixture);
}

/// epoch 路径不在预览缓存根之下时拒绝删除，但其余步骤照做，最后报错。
#[tokio::test]
async fn epoch_outside_the_preview_cache_is_refused() {
    let (fixture, _session) = started().await;
    let outside = fixture.user_root.path().join("outside");
    std::fs::create_dir_all(&outside).expect("outside dir");
    let user_root = fixture.user_root.path();
    let result = teardown(user_root, &data_root(&fixture), Some(&outside));
    assert!(result.is_err());
    assert!(outside.is_dir());
    assert_eq!(count(&fixture, "plugin_kv", STUDIO_PREVIEW_PLUGIN_ID), 0);
    assert_formal_intact(&fixture);
}
