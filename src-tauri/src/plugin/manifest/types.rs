use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct ResourceLimits {
    pub memory_mb: u32,
    pub cpu_percent: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
pub enum PluginWorkspacePlacement {
    #[serde(rename = "replace_files")]
    FilesPane,
    #[serde(rename = "replace_editor")]
    EditorPane,
    #[serde(rename = "replace_both")]
    BothPanes,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginWorkspaceManifest {
    pub id: String,
    pub title: String,
    pub entrypoint: String,
    pub bridge_version: String,
    pub allowed_placements: Vec<PluginWorkspacePlacement>,
    pub default_placement: PluginWorkspacePlacement,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worker: Option<String>,
    /// 文件拖放声明。声明它等于告诉宿主"把落在本面板上的拖拽文件摆渡进本插件
    /// 的 blob 存储再通知我"；不声明则拖放落在该面板上被直接忽略。插件永远
    /// 拿不到 OS 路径——宿主读字节、写 blob，插件只收 blob 描述。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drops: Option<PluginWorkspaceDrops>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub capture_providers: Option<Vec<PluginWorkspaceCaptureProvider>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub connect: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginWorkspaceCaptureProvider {
    pub id: String,
    pub description: String,
    pub max_long_edge: u32,
}

/// 工作区文件拖放的接受范围。上限是硬顶：拖放是用户主动动作，但插件不能借它
/// 声明一个"什么都收、多大都收"的入口。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginWorkspaceDrops {
    /// 接受的扩展名白名单（小写、不含点，如 `wav`）。
    pub extensions: Vec<String>,
    /// 单次拖放最多接受的文件数。
    pub max_files: u32,
    /// 单个文件的字节上限。
    pub max_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginAgentIntegration {
    pub skill_entrypoint: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginContributions {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub knowledge_providers: Vec<PluginKnowledgeProviderContribution>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub workspaces: Vec<PluginWorkspaceManifest>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub skills: Vec<PluginSkillContribution>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub resources: Vec<PluginResourceContribution>,
    /// 宿主原生顶部栏中的声明式状态项。插件不能注入 DOM；动态文本只能由
    /// 签名清单指定的 worker 方法返回，并由宿主限频、裁剪后渲染。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub topbar_items: Vec<super::topbar_types::PluginTopbarContribution>,
    /// 0.4.5 出现位置。空数组不序列化，旧包签名字节不变。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub windows: Vec<super::surface_types::PluginWindowContribution>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pages: Vec<super::surface_types::PluginPageContribution>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub profile_items: Vec<super::surface_types::PluginProfileItemContribution>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub editors: Vec<super::surface_types::PluginEditorContribution>,
    /// 新对话示例卡（0.4.5）。和 `topbar_items` 一样只声明数据；动态卡由 `starter_provider`
    /// 指定的 Worker 方法返回，宿主校验、缓存后渲染。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[specta(optional)]
    pub starter_cards: Vec<super::starter_types::PluginStarterCardContribution>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub starter_provider: Option<super::starter_types::PluginStarterProviderContribution>,
    /// 对话包裹（0.4.6）：插件声明、用户手势放进输入框的对象。只声明数据，不要求 Worker。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[specta(optional)]
    pub chat_chips: Vec<super::chat_chip_types::PluginChatChipContribution>,
}

impl PluginContributions {
    /// 是否声明了 0.4.5 新出现位置（窗口 / 页面 / 信息条 / 编辑器）。
    pub fn has_surface_locations(&self) -> bool {
        !self.windows.is_empty()
            || !self.pages.is_empty()
            || !self.profile_items.is_empty()
            || !self.editors.is_empty()
    }

    /// 是否声明了新对话示例卡（静态卡或动态卡提供者）。
    pub fn has_starter_cards(&self) -> bool {
        !self.starter_cards.is_empty() || self.starter_provider.is_some()
    }

    /// 是否声明了对话包裹。
    pub fn has_chat_chips(&self) -> bool {
        !self.chat_chips.is_empty()
    }

    /// 某个包裹的声明。
    pub fn chat_chip(
        &self,
        chip_id: &str,
    ) -> Option<&super::chat_chip_types::PluginChatChipContribution> {
        self.chat_chips.iter().find(|chip| chip.id == chip_id)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginKnowledgeProviderContribution {
    pub id: String,
    pub worker: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginSkillContribution {
    pub id: String,
    pub entrypoint: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginResourceContribution {
    pub id: String,
    pub path: String,
    pub media_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PluginWorkerIsolation {
    SandboxedPlugin,
    DevUnrestricted,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PluginWorkerActivation {
    OnDemand,
    OnStartup,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PluginTriggerKind {
    Interval,
    Startup,
    Resume,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PluginTriggerCatchUp {
    Skip,
    Once,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginTriggerManifest {
    pub id: String,
    pub kind: PluginTriggerKind,
    pub worker: String,
    pub operation: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub minimum_interval_seconds: Option<u64>,
    #[serde(default)]
    pub default_enabled: bool,
    pub catch_up: PluginTriggerCatchUp,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PluginEventChannelKind {
    Sse,
    Websocket,
    /// Cloud webhook relays are consumed through an authenticated WebSocket connection.
    Webhook,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginEventChannelManifest {
    pub id: String,
    pub kind: PluginEventChannelKind,
    pub worker: String,
    pub operation: String,
    pub url: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub credential_refs: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub protocols: Vec<String>,
    #[serde(default)]
    pub default_enabled: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PluginWorkerExecutionPolicy {
    Sandbox,
    Trusted,
}

impl PluginWorkerExecutionPolicy {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Sandbox => "sandbox",
            Self::Trusted => "trusted",
        }
    }
}

fn default_worker_execution_policy() -> PluginWorkerExecutionPolicy {
    PluginWorkerExecutionPolicy::Sandbox
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginWorkerResourceLimits {
    pub memory_mb: u32,
    pub cpu_percent: u32,
    pub max_inflight: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginWorkerManifest {
    pub id: String,
    pub entrypoint: String,
    pub protocol_version: String,
    pub isolation: PluginWorkerIsolation,
    pub activation: PluginWorkerActivation,
    pub resource_limits: PluginWorkerResourceLimits,
    #[serde(default = "default_worker_execution_policy")]
    pub execution_policy: PluginWorkerExecutionPolicy,
    /// 只允许宿主（`WorkerCaller.origin == host`）调用的方法。空数组不序列化，
    /// 保证未声明的现存插件签名字节不变。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub host_only_methods: Vec<String>,
}

impl PluginWorkerManifest {
    pub fn is_host_only_method(&self, method: &str) -> bool {
        self.host_only_methods.iter().any(|item| item == method)
    }
}
