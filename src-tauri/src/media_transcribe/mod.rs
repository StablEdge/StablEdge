//! 音视频转写：Agent 工具 `transcribe_media` 的宿主侧。
//!
//! 调用链：sidecar 工具 → Security Gateway `/secure/media/transcribe` → 宿主按对话工作区校验
//! 源文件 → 随包 ffmpeg 探测（时长、音轨、静音）→ 按识别服务的能力声明转码、切段（可只转
//! 裁剪区间）→ `asr_client` 逐段提交并等待结果 → 合并成逐句结构 → 渲染正文与导出文件。
//!
//! 音频字节和凭据都不经过 sidecar；音频内容、识别文本不进日志。业务代码里不出现任何模型或
//! 供应商名，模式、模型和格式只按能力声明（modes / features / constraints）选。
//!
//! 本模块分层：
//! - [`codes`]：错误码；[`constants`]：阈值和时限；
//! - [`ffmpeg`]：定位并受控运行随包 ffmpeg；[`args`]：命令行参数；
//! - [`probe`]：解析探测输出；[`plan`]：选格式、算分段；
//! - [`options`]：请求参数（开关、导出格式、裁剪、语言、旧 `output`）；[`select`]：按能力选模式和模型；
//! - [`workdir`]：任务临时目录与分段清单；[`merge`]：合并各段结果；[`render`]：正文与各导出格式；
//! - [`job`]：一次转写的编排；[`error`]：失败的码与说明；[`export`]：文件落点与不覆盖的写入；
//!   [`output`]：结果交回方式。
//!
//! 网关路由在 `security::server::routes::media_transcribe`。

pub(crate) mod args;
pub(crate) mod codes;
pub(crate) mod constants;
pub(crate) mod error;
pub(crate) mod export;
pub(crate) mod ffmpeg;
pub(crate) mod job;
pub(crate) mod merge;
pub(crate) mod options;
pub(crate) mod output;
pub(crate) mod plan;
pub(crate) mod probe;
pub(crate) mod render;
pub(crate) mod select;
#[cfg(test)]
pub(crate) mod test_support;
pub(crate) mod workdir;
