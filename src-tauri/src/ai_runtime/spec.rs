//! 运行时规格：宿主执行任何动作前，先把插件声明收敛成一份可信的事实。
//!
//! 这一层的价值不在于结构转换（声明本身就是结构化的），而在于 [`AiRuntimeSpec::from_record`]
//! 是所有 AI 运行时操作的**唯一入口**。发布者门槛与来源白名单在这里各复核一遍：
//! 安装期已经查过，但记录随后在本地数据库里躺了很久，而这条路径的终点是沙箱外的
//! 子进程——它不该建立在"数据库内容一定没被动过"这个假设上。

use crate::plugin::manifest::ai_runtime::{AiRuntimeModel, AiRuntimeRequest, PluginAiRuntime};
use crate::plugin::registry::PluginRecord;

/// 模型来源页的主机模板。与源码主机白名单同理：宿主拼 URL，插件只递枚举名。
const MIRROR_HOST: &str = "https://hf-mirror.com";
const HUGGINGFACE_HOST: &str = "https://huggingface.co";
const MODELSCOPE_HOST: &str = "https://modelscope.cn";

/// 自动下载的目标源。两个平台的 CLI、缓存目录、版本体系都不一样，与其在下载
/// 函数里塞一串 if，不如让规格层把"下哪个仓库、用哪套工具"一次说清。
pub enum ModelDownload {
    /// HF 兼容端点（官方或镜像）。
    HuggingFace {
        endpoint: &'static str,
        repository: String,
        revision: String,
    },
    ModelScope {
        repository: String,
        revision: String,
    },
}

/// 一个插件的 AI 运行时规格。
#[derive(Debug, Clone)]
pub struct AiRuntimeSpec {
    plugin_id: String,
    /// 插件版本。声明随版本变化，注册表据此判断缓存的服务实例是否过期。
    version: String,
    declaration: PluginAiRuntime,
}

impl AiRuntimeSpec {
    /// 从注册表记录取规格。返回 `Err` 即这个插件不该碰 AI 运行时。
    pub fn from_record(record: &PluginRecord) -> Result<Self, String> {
        let declaration = record
            .manifest
            .ai_runtime
            .as_ref()
            .ok_or("AI_RUNTIME_UNSUPPORTED")?;
        // 仅允许官方或用户主动批准安装的插件使用 AI 运行时。
        if !matches!(record.source.as_str(), "official" | "developer") {
            return Err("AI_RUNTIME_PUBLISHER_UNTRUSTED".to_owned());
        }
        declaration
            .validate()
            .map_err(|error| format!("AI_RUNTIME_SPEC_INVALID:{error}"))?;
        Ok(Self {
            plugin_id: record.plugin_id.clone(),
            version: record.version.clone(),
            declaration: declaration.clone(),
        })
    }

    /// 测试用：绕过注册表直接构造。
    #[cfg(test)]
    pub(crate) fn for_tests(plugin_id: &str, declaration: PluginAiRuntime) -> Self {
        Self {
            plugin_id: plugin_id.to_owned(),
            version: "0.0.0-test".to_owned(),
            declaration,
        }
    }

    pub fn plugin_id(&self) -> &str {
        &self.plugin_id
    }

    pub fn version(&self) -> &str {
        &self.version
    }

    pub fn repository(&self) -> &str {
        &self.declaration.source.repository
    }

    pub fn revision(&self) -> &str {
        &self.declaration.source.revision
    }

    pub fn python_version(&self) -> &str {
        &self.declaration.python.version
    }

    pub fn extras(&self) -> &[String] {
        &self.declaration.python.extras
    }

    /// 源码是 requirements 项目时的文件路径（相对源码根）；`None` 即标准 uv 项目。
    pub fn requirements(&self) -> Option<&str> {
        self.declaration.python.requirements.as_deref()
    }

    pub fn packages(&self) -> &[String] {
        &self.declaration.python.packages
    }

    /// 该设备偏好下的 torch 构建名。`None` 表示这不是 PyTorch 项目，安装时既不设
    /// `UV_TORCH_BACKEND` 也不做 import 校验。
    pub fn torch_backend(&self, wants_gpu: bool) -> Option<&str> {
        let backend = self.declaration.python.torch_backend.as_ref()?;
        Some(if wants_gpu {
            &backend.gpu
        } else {
            &backend.cpu
        })
    }

    /// 推荐 GPU 所需的最低显存（MiB）。
    pub fn min_vram_mib(&self) -> u64 {
        u64::from(self.declaration.hardware.min_vram_gib) << 10
    }

    /// 该设备偏好下的依赖下载体量（GiB），仅用于文案。
    pub fn install_gib(&self, wants_gpu: bool) -> u32 {
        let size = &self.declaration.hardware.install_gib;
        if wants_gpu {
            size.gpu
        } else {
            size.cpu
        }
    }

    /// GPU 相对 CPU 多下载的体量（GiB）。设备选择页要回答的就是这道题。
    pub fn install_gib_delta(&self) -> u32 {
        self.install_gib(true)
            .saturating_sub(self.install_gib(false))
    }

    pub fn companion_resource_id(&self) -> &str {
        &self.declaration.companion.resource_id
    }

    pub fn companion_entry(&self) -> &str {
        &self.declaration.companion.entry
    }

    pub fn companion_working_directory(&self) -> &str {
        &self.declaration.companion.working_directory
    }

    pub fn companion_python_paths(&self) -> &[String] {
        &self.declaration.companion.python_paths
    }

    pub fn gpu_args(&self) -> &[String] {
        &self.declaration.companion.gpu_args
    }

    pub fn token_env_aliases(&self) -> &[String] {
        &self.declaration.companion.token_env_aliases
    }

    pub fn model(&self) -> Option<&AiRuntimeModel> {
        self.declaration.model.as_ref()
    }

    pub fn health_path(&self) -> &str {
        &self.declaration.endpoints.health
    }

    pub fn request(&self, name: &str) -> Option<&AiRuntimeRequest> {
        self.declaration.endpoints.requests.get(name)
    }

    /// 部署前要求的可用预算。
    pub fn headroom_bytes(&self) -> u64 {
        u64::from(self.declaration.headroom_gib) << 30
    }

    /// 模型来源页 URL。**只认枚举名**：插件递不进任意网址，否则 `open_model_source`
    /// 就成了"让宿主打开任意链接"的通用能力。
    pub fn model_source_url(&self, source: &str) -> Option<String> {
        let model = self.model()?;
        let (repository, revision) = (&model.repository, &model.revision);
        match source {
            "mirror" => Some(format!("{MIRROR_HOST}/{repository}/tree/{revision}")),
            "huggingface" => Some(format!("{HUGGINGFACE_HOST}/{repository}/tree/{revision}")),
            // ModelScope 的 revision 体系与 HF 不通用，只能给文件列表页。
            "modelscope" => {
                let mirror = model.modelscope.as_ref()?;
                Some(format!(
                    "{MODELSCOPE_HOST}/models/{}/files",
                    mirror.repository
                ))
            }
            _ => None,
        }
    }

    /// 自动下载的目标。默认建议镜像：直连在部分链路上不可用，而这一步失败用户
    /// 就得回到手动放置。
    pub fn model_download(&self, source: &str) -> Option<ModelDownload> {
        let model = self.model()?;
        let hugging_face = |endpoint| ModelDownload::HuggingFace {
            endpoint,
            repository: model.repository.clone(),
            revision: model.revision.clone(),
        };
        match source {
            "mirror" => Some(hugging_face(MIRROR_HOST)),
            "huggingface" => Some(hugging_face(HUGGINGFACE_HOST)),
            "modelscope" => model
                .modelscope
                .as_ref()
                .map(|mirror| ModelDownload::ModelScope {
                    repository: mirror.repository.clone(),
                    revision: mirror.revision.clone(),
                }),
            _ => None,
        }
    }
}

impl ModelDownload {
    /// 展示给用户的来源名。下载失败时用户第一个要判断的就是"是不是这个源不通"。
    pub fn label(&self) -> &str {
        match self {
            Self::HuggingFace { endpoint, .. } => endpoint,
            Self::ModelScope { .. } => MODELSCOPE_HOST,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn declaration() -> PluginAiRuntime {
        serde_json::from_value(serde_json::json!({
            "source": {
                "repository": "https://github.com/example-org/example-runtime.git",
                "revision": "0123456789abcdef0123456789abcdef01234567"
            },
            "python": {
                "version": "3.11",
                "torch_backend": { "gpu": "auto", "cpu": "cpu" }
            },
            "companion": {
                "resource_id": "companion-server",
                "entry": "api.py",
                "working_directory": "src",
                "python_paths": []
            },
            "model": {
                "repository": "ExampleTeam/ExampleModel",
                "revision": "89abcdef0123456789abcdef0123456789abcdef",
                "approx_gib": 5.9,
                "files": ["config.yaml"]
            },
            "hardware": { "min_vram_gib": 6, "install_gib": { "gpu": 8, "cpu": 2 } },
            "headroom_gib": 32,
            "endpoints": {
                "health": "/v1/health",
                "requests": {
                    "synthesize": {
                        "path": "/v1/synthesize",
                        "timeout_secs": 900,
                        "response": { "kind": "blob", "file_name": "out.wav" }
                    }
                }
            }
        }))
        .expect("declaration parses")
    }

    fn record(source: &str) -> PluginRecord {
        let manifest: crate::plugin::manifest::PluginManifest =
            serde_json::from_value(serde_json::json!({
                "schema_version": 3,
                "plugin_id": "com.example.runtime",
                "name": "Example Runtime",
                "version": "1.0.0",
                "minimum_app_version": "0.3.7",
                "contributions": {
                    "resources": [{
                        "id": "companion-server",
                        "path": "payload/resources/api.py",
                        "media_type": "text/x-python"
                    }]
                },
                "requested_permissions": [{
                    "permission": "runtime.ai",
                    "worker": "main"
                }],
                "ai_runtime": declaration(),
                "platforms": ["windows-x86_64"],
                "files": {},
                "publisher": "Example",
                "publisher_key_id": "test-key",
                "signature": "test-signature"
            }))
            .expect("generic manifest fixture");
        PluginRecord {
            plugin_id: manifest.plugin_id.clone(),
            version: manifest.version.clone(),
            source: source.to_owned(),
            status: "enabled".to_owned(),
            manifest,
            permissions: vec!["runtime.ai".to_owned()],
            granted_permissions: vec!["runtime.ai".to_owned()],
            workspace_permissions: Vec::new(),
            host_permissions: Vec::new(),
            installed_at: 0,
            updated_at: 0,
            trust_level: crate::plugin::trust::TRUST_OFFICIAL.to_owned(),
            installed_by: None,
        }
    }

    #[test]
    fn headroom_and_sources_come_from_the_declaration() {
        let spec = AiRuntimeSpec::for_tests("com.example.tts", declaration());
        assert_eq!(spec.headroom_bytes(), 32 << 30);
        assert_eq!(spec.python_version(), "3.11");
        assert!(spec
            .model_source_url("mirror")
            .expect("mirror url")
            .starts_with("https://hf-mirror.com/ExampleTeam/ExampleModel/tree/89ab"));
        assert!(spec.model_source_url("https://evil.example.com").is_none());
    }

    /// 显存门槛、依赖体量、是不是 torch 项目，全部来自声明——宿主里不该再有一份
    /// 按某个模型标定的默认值。
    #[test]
    fn device_thresholds_come_from_the_declaration() {
        let spec = AiRuntimeSpec::for_tests("com.example.tts", declaration());
        assert_eq!(spec.min_vram_mib(), 6144);
        assert_eq!(spec.install_gib(true), 8);
        assert_eq!(spec.install_gib_delta(), 6);
        assert_eq!(spec.torch_backend(true), Some("auto"));
        assert_eq!(spec.torch_backend(false), Some("cpu"));
    }

    /// 没声明 torch 的运行时不该被塞一个 `UV_TORCH_BACKEND`。
    #[test]
    fn runtimes_without_torch_declare_no_backend() {
        let mut raw = declaration();
        raw.python.torch_backend = None;
        let spec = AiRuntimeSpec::for_tests("com.example.asr", raw);
        assert_eq!(spec.torch_backend(true), None);
    }

    /// ModelScope 没声明就既打不开也下不了，而不是拼一个大概率 404 的地址。
    #[test]
    fn modelscope_requires_its_own_declaration() {
        let spec = AiRuntimeSpec::for_tests("com.example.tts", declaration());
        assert!(spec.model_source_url("modelscope").is_none());
        assert!(spec.model_download("modelscope").is_none());
        assert!(spec.model_download("mirror").is_some());
    }

    /// 一方签名的包能拿到运行时；第三方发布者的包即便清单完全合法也不行。
    #[test]
    fn only_first_party_records_yield_a_spec() {
        assert!(AiRuntimeSpec::from_record(&record("official")).is_ok());
        assert!(AiRuntimeSpec::from_record(&record("developer")).is_ok());
        assert_eq!(
            AiRuntimeSpec::from_record(&record("publisher")).unwrap_err(),
            "AI_RUNTIME_PUBLISHER_UNTRUSTED"
        );
    }
}
