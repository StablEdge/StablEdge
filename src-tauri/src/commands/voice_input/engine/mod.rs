//! 听写的运行时引擎：麦克风采集、边录边切段、后台转写队列、会话状态机、事件出口。
//! 纯逻辑（人声判定、断句规则、上传编码）在上一层，不依赖音频设备。
//! 听写只录音，转写经 [`super::runtime::Transcriber`] 交给宿主转发 DAB，本机不做识别。

pub mod audio;
pub mod dictation;
pub mod emit;
pub mod segment_queue;
#[cfg(test)]
mod segment_queue_tests;
pub mod session;
