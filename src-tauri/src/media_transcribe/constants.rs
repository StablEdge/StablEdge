//! 音视频转写的可调参数（零魔法值：阈值、时限、格式都在这里）。

use std::time::Duration;

// ── 随包 ffmpeg（路径布局见 `runtime_bin::ffmpeg_exe`） ──
/// 输入输出路径都加这个前缀，避免文件名被当成其他协议或参数解析。
pub(crate) const FFMPEG_FILE_PREFIX: &str = "file:";
/// 只允许本地文件和管道（`-progress pipe:1`）。
pub(crate) const FFMPEG_PROTOCOL_WHITELIST: &str = "file,pipe";
/// 子进程只保留这些环境变量，其余一律清掉。
pub(crate) const FFMPEG_ENV_KEEP: &[&str] = &["SystemRoot"];
/// ffmpeg 的临时文件目录指向任务临时目录。
pub(crate) const FFMPEG_ENV_TEMP: &[&str] = &["TEMP", "TMP"];
/// stderr 只保留尾部这么多字节用于解析（时长、音量、报错原因），不进日志。
pub(crate) const FFMPEG_STDERR_TAIL_BYTES: usize = 64 * 1024;
/// 探测阶段 stderr 头部保留的字节（输入流信息在开头）。
pub(crate) const FFMPEG_STDERR_HEAD_BYTES: usize = 32 * 1024;
/// 进度（`out_time`）这么久不动就认为卡住了。
pub(crate) const FFMPEG_STALL_TIMEOUT: Duration = Duration::from_secs(90);
/// 单次 ffmpeg 的总时限 = 基数 + 媒体时长 × 系数（解码 + 编码按不慢于实时的一半估）。
pub(crate) const FFMPEG_TIMEOUT_BASE: Duration = Duration::from_secs(120);
pub(crate) const FFMPEG_TIMEOUT_PER_MEDIA_SECOND: f64 = 0.5;

// ── 统一的上传音频格式 ──
pub(crate) const TARGET_SAMPLE_RATE: &str = "16000";
pub(crate) const TARGET_CHANNELS: &str = "1";
pub(crate) const OPUS_BITRATE: &str = "32k";
/// libopus 的语音优化模式。
pub(crate) const OPUS_APPLICATION: &str = "voip";
/// libopus 用受限 VBR：默认的自由 VBR 遇到音调性强的内容会远超目标码率（随包 ffmpeg 实测纯音
/// 约 6.1 KB/s），按码率估的段长就会超过上传上限；受限 VBR 实测约 4.1 KB/s。
pub(crate) const OPUS_VBR_MODE: &str = "constrained";
/// 估算分段字节数用的每秒字节（按偏大估）：受限 VBR 的 opus 32 kbps 加 Ogg 封装开销；
/// flac / wav 按未压缩算。
pub(crate) const OPUS_BYTES_PER_SECOND: f64 = 4_400.0;
pub(crate) const PCM_BYTES_PER_SECOND: f64 = 32_000.0;
/// 分段字节估算只用到上限的这个比例，留出容器头和估算误差的余量。
pub(crate) const SEGMENT_BYTES_SAFETY_RATIO: f64 = 0.85;
/// 分段时长上限也留一点余量（切点落在包边界上，实际会略长）。
pub(crate) const SEGMENT_SECONDS_SAFETY_RATIO: f64 = 0.95;
/// 模型没有声明时长上限时，单段最长这么久（太长的单个任务容易排队超时）。
pub(crate) const DEFAULT_MAX_SEGMENT_SECONDS: f64 = 3_600.0;
/// 分段不短于这个时长，避免上限配置异常时切出成百上千段。
pub(crate) const MIN_SEGMENT_SECONDS: f64 = 60.0;
/// 每段再加的余量（秒）：编码器会在末尾补几毫秒（opus 实测 6.5 ms），段长正好等于时长或等分时，
/// 尾巴会另成一个极短的段；只有一段时也要加。
pub(crate) const SEGMENT_TAIL_SLACK_SECS: f64 = 1.0;
/// 单次转写的媒体时长上限。
pub(crate) const MAX_MEDIA_SECONDS: f64 = 4.0 * 3_600.0;
pub(crate) const BYTES_PER_MEGABYTE: f64 = 1_048_576.0;

// ── 静音判断（ffmpeg volumedetect 的 max_volume，单位 dB） ──
/// 整段峰值低于这个值就当作没有声音。数字静音是 -91 dB 左右，正常说话的峰值在 -30 dB 以上。
pub(crate) const SILENCE_MAX_VOLUME_DB: f64 = -50.0;

// ── 识别等待 ──
/// 单段识别的等待时限 = 模型声明的超时（没有时用默认值）+ 余量。
pub(crate) const ASR_DEFAULT_MODEL_TIMEOUT: Duration = Duration::from_secs(600);
pub(crate) const ASR_WAIT_MARGIN: Duration = Duration::from_secs(120);

// ── 结果 ──
/// 全文超过这么多字符时不直接塞回上下文，写进文件，只回预览。
pub(crate) const INLINE_TEXT_LIMIT_CHARS: usize = 20_000;
/// 写文件时回给 Agent 的预览长度。
pub(crate) const PREVIEW_CHARS: usize = 1_500;
/// 导出文件与超长自动保存的落点：对话工作目录下的这个子目录。
pub(crate) const TRANSCRIPTS_DIR: &str = "transcripts";
/// 工作目录不可用（SSH 对话、全局目录没配、写入裁决不放行）时退回
/// `<conversations_dir>/<thread_id>/out/`，保证已经识别的结果不丢。
pub(crate) const CONVERSATION_OUT_DIR: &str = "out";
/// 重名时加在文件名后的序号分隔符：`meeting.srt`、`meeting-2.srt`……，不覆盖已有文件。
pub(crate) const AUTO_SAVE_COUNTER_SEPARATOR: &str = "-";
/// 裁剪时文件名里的区间标记：`meeting_60-180.srt`。
pub(crate) const TRIM_TAG_SEPARATOR: &str = "_";
pub(crate) const TRIM_RANGE_SEPARATOR: &str = "-";
/// 超长自动保存（没有导出 txt 时）的扩展名。
pub(crate) const AUTO_SAVE_EXTENSION: &str = "md";
/// 一个文件名最多试这么多个序号，都被占用就报写入失败（全文仍直接回给 Agent）。
pub(crate) const AUTO_SAVE_MAX_ATTEMPTS: usize = 100;
/// json 导出的结构版本。
pub(crate) const TRANSCRIPT_JSON_SCHEMA: &str = "stabledge.transcript/1";
/// 分段识别且要了说话人时，标签前加段号：`P2-SPK0`（各段编号互相独立）。
pub(crate) const SEGMENT_LABEL_PREFIX: &str = "P";
pub(crate) const SEGMENT_LABEL_SEPARATOR: &str = "-";
/// 对话行 `SPK0：……` 里说话人标签的最大长度；更长或含空白的当作正文。
pub(crate) const SPEAKER_LABEL_MAX_CHARS: usize = 24;
pub(crate) const MILLIS_PER_SECOND: f64 = 1_000.0;

// ── 结果里的提醒（`warnings`；sidecar `media_transcribe_constants.py` 有同名常量） ──
/// 要了说话人，模型也声明支持，但结果里一个说话人都没有。
pub(crate) const WARNING_SPEAKER_MISSING: &str = "speaker_missing";
/// 分段识别：说话人编号逐段独立，标签带了段号。
pub(crate) const WARNING_SPEAKERS_PER_SEGMENT: &str = "speakers_per_segment";
/// 只要时间戳：上游一并识别了说话人，已按要求不输出。
pub(crate) const WARNING_SPEAKERS_DROPPED: &str = "speakers_dropped";
/// 需要时间，但有的句子没带毫秒时间（如旧任务）；这些句子不进 srt / vtt。
pub(crate) const WARNING_TIMESTAMPS_MISSING: &str = "timestamps_missing";
/// `end` 超过媒体时长，已截到结尾。
pub(crate) const WARNING_TRIM_CLAMPED: &str = "trim_clamped";

// ── 请求参数 ──
/// 旧参数 `output` 的取值（过渡一个版本）：`speakers` 等于 `speakers=true`，`timestamps` 等于
/// `timestamps=true`（不再自动带说话人）。响应里的 `output` 也按这三个值回显。
/// sidecar `media_transcribe_constants.py` 有同名常量。
pub(crate) const OUTPUT_TEXT: &str = "text";
pub(crate) const OUTPUT_SPEAKERS: &str = "speakers";
pub(crate) const OUTPUT_TIMESTAMPS: &str = "timestamps";
/// 导出格式（也是扩展名）。srt / vtt / json 自带时间，选了就按要时间识别。
pub(crate) const FORMAT_TXT: &str = "txt";
pub(crate) const FORMAT_MD: &str = "md";
pub(crate) const FORMAT_SRT: &str = "srt";
pub(crate) const FORMAT_VTT: &str = "vtt";
pub(crate) const FORMAT_JSON: &str = "json";
/// 语言提示（如 `zh`、`en-US`）的最大长度；只收字母、数字和 `-` / `_`。
pub(crate) const LANGUAGE_MAX_CHARS: usize = 16;

// ── 整体时限 ──
/// 一次转写（探测 + 转码 + 逐段识别）的总时限；sidecar 的请求超时在此基础上再加余量。
pub(crate) const JOB_TOTAL_TIMEOUT: Duration = Duration::from_secs(3 * 3_600);

// ── 临时目录 ──
/// `<系统临时目录>/stabledge-media-transcribe/<任务 id>/`；任务结束即删。
pub(crate) const TEMP_ROOT_DIR: &str = "stabledge-media-transcribe";
/// 每次开新任务时顺手清掉超过这个时长的残留任务目录（上次异常退出留下的）。
pub(crate) const TEMP_STALE_AGE: Duration = Duration::from_secs(24 * 3_600);
pub(crate) const SEGMENT_FILE_STEM: &str = "segment_";
pub(crate) const SEGMENT_INDEX_PATTERN: &str = "%05d";
pub(crate) const SEGMENT_LIST_FILE: &str = "segments.csv";
