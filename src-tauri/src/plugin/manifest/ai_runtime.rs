//! `ai_runtime` 声明：把"装什么、从哪装、怎么调"从宿主代码搬进插件清单。
//!
//! 在此之前，IndexTTS 的仓库地址、commit、模型文件清单、multipart 字段名全都以
//! 常量形式写死在 `crate::ai_runtime` 里，第二个 AI 插件必须改宿主源码才能存在。
//! 现在这些事实由插件自己声明，宿主只实现"取源码 → 建环境 → 拉起子进程 → 转发
//! 请求"这套流程。
//!
//! 判断口径也一并搬了过来：显存门槛、依赖体量、是不是 PyTorch 项目——这些都是
//! 某个模型的实测结论而非通用事实，留在宿主里就意味着第二个插件会拿到按第一个
//! 插件标定的推荐。
//!
//! **这些字段处在签名覆盖范围内**：清单一旦改动签名即失效，因此声明的可信度等同
//! 于发布者的可信度。宿主仍然不把它当免检通行证——所有取值在解析时按 [`validate`]
//! 的规则收紧，越权的写法直接让整个插件装不上，而不是等到运行时才出事。

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::{valid_local_id, ManifestError};
use validate::{
    ensure, valid_env_name, valid_flag, valid_model_file, valid_pinned, valid_python_version,
    valid_repository_id, valid_revision, valid_runtime_relative_path, valid_script_name,
    valid_token, validate_path, validate_source_url,
};

mod validate;

/// 声明体量上限。清单要整体进签名与 JCS 规范化，不该膨胀成配置文件。
const MAX_FILES: usize = 64;
const MAX_LIST: usize = 32;
const MAX_REQUESTS: usize = 8;

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct PluginAiRuntime {
    pub source: AiRuntimeSource,
    pub python: AiRuntimePython,
    pub companion: AiRuntimeCompanion,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<AiRuntimeModel>,
    pub hardware: AiRuntimeHardware,
    pub endpoints: AiRuntimeEndpoints,
    /// 开始部署前要求的可用预算（GiB）。宿主据此在下载前就拒绝明显装不下的配置。
    pub headroom_gib: u32,
}

/// 源码来源。只支持 git：需要的是"可固定到某个 commit 的可复现取回"。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct AiRuntimeSource {
    pub repository: String,
    /// 完整 40 位 commit sha。不接受分支名或 tag：那些会在上游改动后悄悄改变
    /// 实际执行的代码，而签名只覆盖清单、覆盖不到远端仓库。
    pub revision: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct AiRuntimePython {
    /// 形如 `3.11`。由 uv 下载对应解释器，与宿主自带的 Python 无关。
    pub version: String,
    /// 源码仓库没有 `pyproject.toml` 时，声明 requirements 文件（相对源码根，
    /// 如 `requirements.txt`）。声明后安装改走 `uv venv` + `uv pip install -r`。
    /// 上游项目是哪种布局只有插件知道；不声明则默认按 uv 项目 `uv sync`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub requirements: Option<String>,
    /// `uv sync --extra` 的可选依赖组。与 `requirements` 互斥：extras 是
    /// pyproject 的概念，requirements 项目声明它只能是配置错误。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub extras: Vec<String>,
    /// 项目依赖之外要补装的包，必须带 `==` 锁定版本。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub packages: Vec<String>,
    /// torch 构建选择。**声明它等于告诉宿主"这是个 PyTorch 项目"**：安装时按
    /// 设备偏好设 `UV_TORCH_BACKEND`，装完再跑一次 import 把实际拿到的构建与
    /// CUDA 可用性打进日志。不是 torch 项目就省略——宿主不会凭空塞一个它自己
    /// 也不知道对端认不认的环境变量。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub torch_backend: Option<AiRuntimeTorchBackend>,
}

/// 两种设备各自的 torch 构建名，直接作为 `UV_TORCH_BACKEND` 的取值。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct AiRuntimeTorchBackend {
    /// 常用 `auto`：交给 uv 按实际驱动版本挑 CUDA 轮子，比写死 `cu128` 稳。
    pub gpu: String,
    pub cpu: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct AiRuntimeCompanion {
    /// 指向 `contributions.resources` 里的脚本条目，随插件包一起签名。
    pub resource_id: String,
    /// 脚本落到运行时目录后的文件名。
    pub entry: String,
    /// companion 的工作目录，相对运行时根（如 `src`）。
    #[serde(default)]
    pub working_directory: String,
    /// 注入 `PYTHONPATH` 的目录，均相对运行时根。空数组表示源码无需直接导入。
    #[serde(default)]
    pub python_paths: Vec<String>,
    /// 仅 GPU 模式追加的启动参数（如 `--fp16`）。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub gpu_args: Vec<String>,
    /// 旧 companion 读取过的令牌环境变量别名。宿主始终下发标准
    /// `STABLEDGE_RUNTIME_TOKEN`，这里只用于升级兼容，并由插件清单承担具体名称。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub token_env_aliases: Vec<String>,
}

/// 硬件门槛与体量提示。宿主据此做 CPU/GPU 推荐和安装文案。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct AiRuntimeHardware {
    /// 推荐 GPU 所需的最低显存（GiB）。低于此值即便有卡也推荐 CPU：显存不够的
    /// 结局是生成到一半 OOM，比"慢"更难排查。
    pub min_vram_gib: u32,
    /// 依赖下载体量（GiB），只用于文案。用户在设备选择页面对的是"多下 6 GB 换
    /// 多快"这道题，不给数字等于让他盲选。
    pub install_gib: AiRuntimeInstallSize,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct AiRuntimeInstallSize {
    pub gpu: u32,
    pub cpu: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct AiRuntimeModel {
    /// Hugging Face 仓库标识（`owner/name`）。宿主按枚举名拼出镜像与官方两条
    /// URL，插件递不进任意网址。
    pub repository: String,
    pub revision: String,
    /// 体量提示，仅用于 UI 文案。
    pub approx_gib: f64,
    /// 旧版布局目录（相对 `current/`）。老用户的模型放在那里，识别到就继续用，
    /// 不逼他们重下一遍。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub legacy_dir: Option<String>,
    /// ModelScope 上的同一份模型。单独声明是因为 HF 的 commit sha 在那边不成立，
    /// 仓库名也未必相同；不声明则这个来源既打不开也下不了，而不是拼一个大概率
    /// 404 的地址给用户。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modelscope: Option<AiRuntimeModelMirror>,
    /// 判定"模型齐了没有"的文件清单，相对模型目录。
    pub files: Vec<String>,
}

/// 另一个模型托管平台上的同一份模型。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct AiRuntimeModelMirror {
    pub repository: String,
    /// 分支、tag 或 sha，取决于该平台自己的版本体系。
    pub revision: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct AiRuntimeEndpoints {
    /// 健康检查路径，须返回 `{"status":"ready"}`。
    pub health: String,
    /// 具名请求。插件只能调用这里声明过的名字。
    pub requests: BTreeMap<String, AiRuntimeRequest>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct AiRuntimeRequest {
    pub path: String,
    pub timeout_secs: u32,
    /// 必须为 `true` 才放行的确认位（如声音权利确认）。宿主替 UI 把关，避免这类
    /// 合规开关散落在插件代码里被顺手忘掉。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub confirmations: Vec<String>,
    /// 允许透传的文本字段。**未声明的键一律丢弃**——插件不能借转发通道往运行时
    /// 塞任意参数。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fields: Vec<AiRuntimeField>,
    /// 宿主固定附加的字段，插件改不了。
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub constants: BTreeMap<String, String>,
    /// 二进制部件。取值是 workspace blob id，字节由宿主自己去取。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub blobs: Vec<AiRuntimeBlob>,
    pub response: AiRuntimeResponse,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct AiRuntimeField {
    pub name: String,
    #[serde(default)]
    pub required: bool,
    /// 缺省值。为空表示该字段可省略。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct AiRuntimeBlob {
    pub name: String,
    #[serde(default)]
    pub required: bool,
    /// multipart 里报给对端的文件名。
    pub file_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct AiRuntimeResponse {
    /// `blob`：响应体存进 workspace blob，回 id；`json`：解析后回对象；`text`：
    /// 回字符串。后两种是给转写、补全这类"结果本身就是文本"的运行时用的——只留
    /// `blob` 会逼它们把一句话包成文件再让插件读回来。
    pub kind: String,
    /// 仅 `blob` 用：存进 workspace 时的文件名。其它 kind 必须省略。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_name: Option<String>,
    /// 允许回传给插件的响应头。同样是白名单：不声明就不下发。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub headers: Vec<String>,
}

impl PluginAiRuntime {
    /// 解析期校验。任一条不满足即整包拒装——这些取值最终会变成子进程的命令行与
    /// 网络请求，没有"宽容处理"的余地。
    ///
    /// 对外可见是有意的：运行时侧在真正拿它去执行前会再跑一遍（见
    /// `crate::ai_runtime::AiRuntimeSpec::from_record`）。校验在安装期做过一次，
    /// 但那之后声明在本地数据库里躺了很久，落库路径出问题时不该由子进程来承担。
    pub fn validate(&self) -> Result<(), ManifestError> {
        validate_source_url(&self.source.repository)?;
        ensure(valid_revision(&self.source.revision))?;
        self.python.validate()?;
        ensure(valid_local_id(&self.companion.resource_id))?;
        ensure(valid_script_name(&self.companion.entry))?;
        ensure(valid_runtime_relative_path(
            &self.companion.working_directory,
        ))?;
        ensure(self.companion.python_paths.len() <= 8)?;
        let mut python_paths = std::collections::HashSet::new();
        ensure(
            self.companion
                .python_paths
                .iter()
                .all(|item| valid_runtime_relative_path(item) && python_paths.insert(item)),
        )?;
        ensure(self.companion.gpu_args.len() <= MAX_LIST)?;
        ensure(self.companion.gpu_args.iter().all(|item| valid_flag(item)))?;
        ensure(self.companion.token_env_aliases.len() <= 8)?;
        let mut token_env_aliases = std::collections::HashSet::new();
        ensure(self.companion.token_env_aliases.iter().all(|item| {
            valid_env_name(item)
                && item != "STABLEDGE_RUNTIME_TOKEN"
                && token_env_aliases.insert(item)
        }))?;
        ensure(self.hardware.min_vram_gib <= 512)?;
        ensure(self.hardware.install_gib.gpu <= 1024 && self.hardware.install_gib.cpu <= 1024)?;
        ensure((1..=512).contains(&self.headroom_gib))?;
        if let Some(model) = &self.model {
            model.validate()?;
        }
        validate_path(&self.endpoints.health)?;
        ensure(
            !self.endpoints.requests.is_empty() && self.endpoints.requests.len() <= MAX_REQUESTS,
        )?;
        for (name, request) in &self.endpoints.requests {
            ensure(valid_local_id(name))?;
            request.validate()?;
        }
        Ok(())
    }
}

impl AiRuntimePython {
    fn validate(&self) -> Result<(), ManifestError> {
        ensure(valid_python_version(&self.version))?;
        if let Some(requirements) = &self.requirements {
            ensure(!requirements.is_empty() && valid_runtime_relative_path(requirements))?;
            ensure(self.extras.is_empty())?;
        }
        ensure(self.extras.len() <= MAX_LIST)?;
        ensure(self.extras.iter().all(|item| valid_token(item)))?;
        ensure(self.packages.len() <= MAX_LIST)?;
        ensure(self.packages.iter().all(|item| valid_pinned(item)))?;
        ensure(
            self.torch_backend
                .as_ref()
                .is_none_or(|backend| valid_token(&backend.gpu) && valid_token(&backend.cpu)),
        )
    }
}

impl AiRuntimeModel {
    fn validate(&self) -> Result<(), ManifestError> {
        ensure(valid_repository_id(&self.repository))?;
        ensure(valid_revision(&self.revision))?;
        ensure(self.approx_gib.is_finite() && (0.0..=1024.0).contains(&self.approx_gib))?;
        ensure(self.legacy_dir.as_deref().is_none_or(valid_token))?;
        ensure(self.modelscope.as_ref().is_none_or(|mirror| {
            valid_repository_id(&mirror.repository) && valid_token(&mirror.revision)
        }))?;
        ensure(!self.files.is_empty() && self.files.len() <= MAX_FILES)?;
        ensure(self.files.iter().all(|file| valid_model_file(file)))
    }
}

// `AiRuntimeRequest` / `AiRuntimeResponse` 的 validate 实现在 [`validate`] 模块，
// 与其余取值规则同处一文件。

#[cfg(test)]
mod tests;
