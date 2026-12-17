//! 预览启动：保留 id 身份、解包来源、锚点行与失败回收。

use ed25519_dalek::SigningKey;
use std::path::Path;
use tempfile::{tempdir, TempDir};

use super::preview;
use super::service::{PluginStudioService, StudioPreviewSession};
use super::tests::{studio_project, studio_project_with, studio_project_with_host_permission};
use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;
use crate::plugin::registry::{PluginRegistry, STATUS_UNINSTALLED};
use crate::plugin::workspace::{
    PluginWorkspaceError, PluginWorkspaceKvRequest, PluginWorkspaceService,
};

pub(super) const PREVIEW_PORT: u16 = 4321;
pub(super) const PREVIEW_ENTRY: &str = "index.html";

pub(super) struct Fixture {
    pub project: TempDir,
    pub user_root: TempDir,
    pub service: PluginStudioService,
    pub workspace: PluginWorkspaceService,
    pub key: SigningKey,
}

impl Fixture {
    pub(super) async fn with_project(project: TempDir) -> Self {
        let user_root = tempdir().expect("user root");
        let service = PluginStudioService::default();
        let canonical = std::fs::canonicalize(project.path()).expect("canonical root");
        service.open(canonical).await;
        let workspace = PluginWorkspaceService::new(
            user_root.path().join(crate::state::paths::PLUGIN),
            user_root.path().join(crate::state::paths::PLUGINDATA),
            user_root.path().to_path_buf(),
        );
        Self {
            project,
            user_root,
            service,
            workspace,
            key: SigningKey::from_bytes(&[7; 32]),
        }
    }

    pub(super) async fn new() -> Self {
        Self::with_project(studio_project()).await
    }

    pub(super) async fn start(&self) -> Result<StudioPreviewSession, String> {
        self.start_with(&[]).await
    }

    /// 带上用户勾选的本电脑模式 Worker 启动预览。
    pub(super) async fn start_with(
        &self,
        local_mode: &[String],
    ) -> Result<StudioPreviewSession, String> {
        preview::start(
            &self.service,
            self.user_root.path(),
            &self.key,
            &self.workspace,
            PREVIEW_PORT,
            local_mode,
        )
        .await
    }

    pub(super) fn registry(&self) -> PluginRegistry {
        PluginRegistry::new(self.user_root.path().to_path_buf())
    }

    pub(super) fn instance_id(session: &StudioPreviewSession) -> String {
        let workspace = session
            .workspace_session
            .as_ref()
            .expect("workspace preview");
        workspace.instance_id.clone()
    }

    pub(super) fn token(session: &StudioPreviewSession) -> String {
        let workspace = session
            .workspace_session
            .as_ref()
            .expect("workspace preview");
        workspace
            .url
            .split(crate::security::server::PLUGIN_UI_ASSET_PREFIX)
            .nth(1)
            .and_then(|value| value.trim_start_matches('/').split('/').next())
            .expect("preview token")
            .to_string()
    }
}

#[tokio::test]
async fn preview_session_is_issued_under_the_reserved_id() {
    let fixture = Fixture::new().await;
    let session = fixture.start().await.expect("start preview");
    let workspace = session
        .workspace_session
        .as_ref()
        .expect("workspace preview");
    assert_eq!(workspace.plugin_id, STUDIO_PREVIEW_PLUGIN_ID);
    assert_eq!(session.plugin_id, "com.example.studio-preview");

    let registry = fixture.registry();
    assert!(registry.list().expect("registry rows").is_empty());
    let anchor = registry
        .get(STUDIO_PREVIEW_PLUGIN_ID)
        .expect("get anchor")
        .expect("anchor row");
    assert_eq!(anchor.status, STATUS_UNINSTALLED);
    assert!(registry.get(&session.plugin_id).expect("get").is_none());

    // 工程没声明 storage.kv：按预览支持名单授予之后 KV 仍被拒。
    let denied = fixture.workspace.kv_get(&PluginWorkspaceKvRequest {
        instance_id: Fixture::instance_id(&session),
        key: "draft".into(),
    });
    assert!(matches!(
        denied,
        Err(PluginWorkspaceError::PermissionDenied)
    ));
}

/// 资源来自解包后的预览包而不是创作工程：启动后改工程文件，预览看到的仍是包里的字节。
#[tokio::test]
async fn assets_are_served_from_the_unpacked_package() {
    let fixture = Fixture::new().await;
    let session = fixture.start().await.expect("start preview");
    let epoch_root = Path::new(&session.epoch_root);
    assert!(epoch_root.join("package").join("plugin.json").is_file());
    assert!(!epoch_root.join("source").exists());

    let ui = fixture.project.path().join("payload").join("ui");
    std::fs::write(ui.join(PREVIEW_ENTRY), b"<main>edited</main>").expect("edit source");
    let token = Fixture::token(&session);
    let asset = fixture
        .workspace
        .asset(&token, PREVIEW_ENTRY)
        .expect("preview asset");
    assert_eq!(asset.bytes, b"<main>Studio Preview</main>");
}

pub(super) fn grant_rows(user_root: &Path, plugin_id: &str) -> i64 {
    let conn = crate::storage::db::user_schema::open_user_db(user_root).expect("db");
    conn.query_row(
        "SELECT COUNT(*) FROM plugin_worker_grant WHERE plugin_id=?1",
        [plugin_id],
        |row| row.get(0),
    )
    .expect("grant count")
}

/// 预览工程声明了必选宿主权限，锚点行也不能抄走这份声明：读注册表（`list` / `get`）
/// 会触发宿主权限的懒初始化，清单里有 `worker="host"` 的声明就会给保留 id 写授权行。
#[tokio::test]
async fn anchor_row_carries_no_declarations_and_never_seeds_grants() {
    let fixture = Fixture::with_project(studio_project_with_host_permission()).await;
    fixture.start().await.expect("start preview");
    let registry = fixture.registry();
    assert!(registry.list().expect("list").is_empty());
    let anchor = registry
        .get(STUDIO_PREVIEW_PLUGIN_ID)
        .expect("anchor manifest deserializes")
        .expect("anchor row");
    assert_eq!(anchor.status, STATUS_UNINSTALLED);
    assert_eq!(anchor.manifest.plugin_id, STUDIO_PREVIEW_PLUGIN_ID);
    assert!(anchor.manifest.requested_permissions.is_empty());
    assert!(anchor.manifest.workers.is_empty());
    assert!(anchor.manifest.contributions.is_none());
    assert!(anchor.manifest.capabilities.is_empty());
    assert!(anchor.host_permissions.is_empty());
    assert_eq!(
        grant_rows(fixture.user_root.path(), STUDIO_PREVIEW_PLUGIN_ID),
        0
    );
}

/// 打包失败（这里是保留 id 被拒）时既不留锚点行，也不留 epoch 目录。
#[tokio::test]
async fn failed_start_leaves_no_anchor_and_no_epoch() {
    let project = studio_project_with(STUDIO_PREVIEW_PLUGIN_ID);
    let fixture = Fixture::with_project(project).await;
    let error = fixture
        .start()
        .await
        .expect_err("reserved id must not pack");
    assert!(error.starts_with(super::service::STUDIO_PREVIEW_FAILED));
    let anchor = fixture
        .registry()
        .get(STUDIO_PREVIEW_PLUGIN_ID)
        .expect("get");
    assert!(anchor.is_none(), "失败的启动不能留下锚点行");
    assert!(fixture.service.preview_status().await.is_none());
    let cache = super::teardown::preview_cache_root(fixture.user_root.path());
    let leftovers = std::fs::read_dir(&cache)
        .map(|entries| entries.flatten().flat_map(|grant| grant.path().read_dir()))
        .map(|epochs| epochs.flat_map(|entries| entries.flatten()).count())
        .unwrap_or(0);
    assert_eq!(leftovers, 0);
}
