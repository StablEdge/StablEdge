//! macOS 麦克风授权（TCC，mac 分支专属，保护清单待编号「听写麦克风权限」）。
//!
//! 为什么要有：cpal 直接打开默认麦克风，TCC 拒绝时 CoreAudio **不报错**，只送全零帧；听写把
//! 全零帧也算「收到音频」，要等满 60 秒空闲才报「没有听到说话声」，用户点发送时还会被静默吞掉。
//! 所以开麦前先查 `[AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio]`：
//!
//! - 已授权：照常开麦；
//! - 拒绝 / 受限：不开麦，直接报 [`codes::VOICE_INPUT_PERMISSION_DENIED`]；
//! - 未决定：`requestAccessForMediaType:completionHandler:` 弹系统框，在会话线程上等用户作答
//!   （有上限，期间响应取消），允许后再开麦——开流时已授权，不会出现「点了允许当前流仍是静音」。
//!
//! 兜底（[`ZeroAudioGuard`]）：开麦后连续 [`ZERO_AUDIO_ALERT`] 收到的帧全是精确 0.0（真实麦克风
//! 总有底噪），提前结束：授权不在则报权限错误，否则报 `VOICE_INPUT_NO_AUDIO`，不再等满 60 秒。
//!
//! 系统隐私向导（`commands::system_privacy`）的「麦克风」一行也走这里的查询 / 请求。
//!
//! 纯逻辑在所有平台编译进单测；AVFoundation FFI 只在 macOS（[`platform`]）。Windows 正式构建
//! 不编译本模块，听写行为不变。
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use super::codes;
use super::runtime::VoiceControl;
use crate::commands::system_privacy::SystemPrivacyState;
use std::sync::mpsc;
use std::time::{Duration, Instant};

/// 等用户在系统授权框上作答的上限；超时按未授权处理（框还在，用户之后允许了下次即可用）。
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
/// 等作答期间检查取消 / 复查授权的间隔。
const ANSWER_POLL: Duration = Duration::from_millis(100);
/// 开麦后连续这么久只收到精确 0.0 的帧，判定为权限或设备问题。
pub const ZERO_AUDIO_ALERT: Duration = Duration::from_secs(3);
/// 系统设置 › 隐私与安全性 › 麦克风。
pub const SETTINGS_URL: &str =
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone";

/// `AVAuthorizationStatus`。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MicAuthorization {
    /// 0：还没问过，请求时系统会弹框。
    NotDetermined,
    /// 1：被家长控制 / 描述文件限制，用户自己改不了。
    Restricted,
    /// 2：用户拒绝过（或在系统设置里关掉了）。
    Denied,
    /// 3：已允许。
    Authorized,
}

impl MicAuthorization {
    /// 未知取值按「未决定」处理：随后的请求会立刻回调真实结果，不会误拦。
    pub fn from_raw(raw: isize) -> Self {
        match raw {
            1 => Self::Restricted,
            2 => Self::Denied,
            3 => Self::Authorized,
            _ => Self::NotDetermined,
        }
    }
}

/// 系统隐私向导里的状态。现有枚举没有「被拒」，未决定与拒绝 / 受限都映射成 `NotGranted`
/// （与屏幕录制同义：未授权，可请求或去设置打开）；未决定时点「请求授权」弹系统框，已拒绝时
/// 请求会改为打开系统设置（见 [`request_for_settings`]）。拿不到 AVCaptureDevice 时为 `Unsupported`。
pub fn privacy_state(status: Option<MicAuthorization>) -> SystemPrivacyState {
    match status {
        Some(MicAuthorization::Authorized) => SystemPrivacyState::Granted,
        Some(_) => SystemPrivacyState::NotGranted,
        None => SystemPrivacyState::Unsupported,
    }
}

/// 权限被拒 / 受限时听写报的错误。
pub fn permission_denied_error(status: MicAuthorization) -> String {
    let message = match status {
        MicAuthorization::Restricted => "麦克风被系统策略限制，StablEdge 无法使用麦克风",
        _ => "系统设置里没有允许 StablEdge 使用麦克风（隐私与安全性 › 麦克风）",
    };
    codes::tagged(codes::VOICE_INPUT_PERMISSION_DENIED, message)
}

/// 等系统授权框超时。
pub fn request_timeout_error() -> String {
    codes::tagged(
        codes::VOICE_INPUT_PERMISSION_DENIED,
        format!(
            "{} 秒内没有在系统授权框里允许麦克风，已取消听写",
            REQUEST_TIMEOUT.as_secs()
        ),
    )
}

/// 全零帧兜底报的错误：授权不在（中途被关掉、受限）报权限错误，否则是设备没出声。
pub fn zero_audio_error(status: Option<MicAuthorization>) -> String {
    match status {
        Some(denied @ (MicAuthorization::Denied | MicAuthorization::Restricted)) => {
            permission_denied_error(denied)
        }
        Some(MicAuthorization::NotDetermined) => permission_denied_error(MicAuthorization::Denied),
        _ => codes::tagged(
            codes::VOICE_INPUT_NO_AUDIO,
            format!(
                "开麦 {} 秒只收到全零的静音数据，请检查麦克风是否被静音或被其他程序占用",
                ZERO_AUDIO_ALERT.as_secs()
            ),
        ),
    }
}

/// 全零帧兜底：TCC 拒绝时 CoreAudio 送的是精确 0.0，真实麦克风即使安静也有底噪。
/// 只看开麦后的开头一段：收到过任何非零采样就永久解除，不影响之后的正常停顿。
#[derive(Debug, Default)]
pub struct ZeroAudioGuard {
    zero_since: Option<Instant>,
    disarmed: bool,
}

impl ZeroAudioGuard {
    /// 喂一帧；返回 true 表示已连续 [`ZERO_AUDIO_ALERT`] 只收到全零帧，应结束听写。
    pub fn observe(&mut self, frame: &[f32], now: Instant) -> bool {
        if self.disarmed {
            return false;
        }
        if frame.iter().any(|sample| *sample != 0.0) {
            self.disarmed = true;
            self.zero_since = None;
            return false;
        }
        let since = *self.zero_since.get_or_insert(now);
        now.saturating_duration_since(since) >= ZERO_AUDIO_ALERT
    }
}

/// 等系统授权框作答的结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Answer {
    Granted,
    /// 拒绝；带上复查到的状态（受限 / 拒绝）。
    Denied(MicAuthorization),
    TimedOut,
    /// 等作答期间用户取消（或控制通道断开）。
    Cancelled,
}

/// 还没开麦就没什么可「转完再结束」的：停止与取消都按取消处理；打字的动静忽略。
fn cancel_pending(control_rx: &mpsc::Receiver<VoiceControl>) -> bool {
    loop {
        match control_rx.try_recv() {
            Ok(VoiceControl::Stop { .. }) | Err(mpsc::TryRecvError::Disconnected) => return true,
            Ok(VoiceControl::Activity) => continue,
            Err(mpsc::TryRecvError::Empty) => return false,
        }
    }
}

/// 拒绝时复查到的状态只区分「受限」和「拒绝」。
fn denied_status(status: MicAuthorization) -> MicAuthorization {
    if status == MicAuthorization::Restricted {
        MicAuthorization::Restricted
    } else {
        MicAuthorization::Denied
    }
}

/// 在会话线程上等授权回调（`answer` 收到 granted 布尔值）。回调通道意外断开时改为轮询
/// `recheck` 的授权状态。期间每 [`ANSWER_POLL`] 检查一次取消与超时。
pub fn wait_for_answer(
    answer: &mpsc::Receiver<bool>,
    control_rx: &mpsc::Receiver<VoiceControl>,
    timeout: Duration,
    recheck: impl Fn() -> MicAuthorization,
) -> Answer {
    let deadline = Instant::now() + timeout;
    let mut callback_alive = true;
    loop {
        if callback_alive {
            match answer.recv_timeout(ANSWER_POLL) {
                Ok(true) => return Answer::Granted,
                Ok(false) => return Answer::Denied(denied_status(recheck())),
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => callback_alive = false,
            }
        } else {
            match recheck() {
                MicAuthorization::Authorized => return Answer::Granted,
                MicAuthorization::NotDetermined => std::thread::sleep(ANSWER_POLL),
                denied => return Answer::Denied(denied),
            }
        }
        if cancel_pending(control_rx) {
            return Answer::Cancelled;
        }
        if Instant::now() >= deadline {
            return Answer::TimedOut;
        }
    }
}

/// 听写开麦前的授权关卡（会话线程上调用，可能阻塞到用户作答）。
///
/// `Ok(true)` 开麦；`Ok(false)` 等作答期间用户取消；`Err` 为 `CODE:说明` 权限错误。
/// 拿不到 AVCaptureDevice、或 Info.plist 没有麦克风用途说明（开发态裸二进制）时不拦截，照旧开麦。
#[cfg(target_os = "macos")]
pub fn ensure_access(control_rx: &mpsc::Receiver<VoiceControl>) -> Result<bool, String> {
    match platform::status() {
        None | Some(MicAuthorization::Authorized) => Ok(true),
        Some(denied @ (MicAuthorization::Denied | MicAuthorization::Restricted)) => {
            Err(permission_denied_error(denied))
        }
        Some(MicAuthorization::NotDetermined) => {
            let Some(answer) = platform::request() else {
                return Ok(true);
            };
            let recheck = || platform::status().unwrap_or(MicAuthorization::NotDetermined);
            match wait_for_answer(&answer, control_rx, REQUEST_TIMEOUT, recheck) {
                Answer::Granted => Ok(true),
                Answer::Denied(status) => Err(permission_denied_error(status)),
                Answer::TimedOut => Err(request_timeout_error()),
                Answer::Cancelled => Ok(false),
            }
        }
    }
}

/// 全零帧兜底触发时按当下的授权状态选错误码。
#[cfg(target_os = "macos")]
pub fn zero_audio_error_now() -> String {
    zero_audio_error(platform::status())
}

/// 系统隐私向导的查询。
#[cfg(target_os = "macos")]
pub fn current_privacy_state() -> SystemPrivacyState {
    privacy_state(platform::status())
}

/// 系统隐私向导的请求（`spawn_blocking` 里调用）：未决定时弹系统框并等作答（有上限）；
/// 已拒绝时系统框不会再弹，改为打开系统设置的麦克风面板；受限时用户改不了，什么也不做。
#[cfg(target_os = "macos")]
pub fn request_for_settings() {
    match platform::status() {
        Some(MicAuthorization::NotDetermined) => {
            if let Some(answer) = platform::request() {
                let _ = answer.recv_timeout(REQUEST_TIMEOUT);
            }
        }
        Some(MicAuthorization::Denied) => {
            if let Err(error) = crate::security::system_open::open_settings_link(SETTINGS_URL) {
                tracing::warn!(%error, "failed to open microphone privacy settings");
            }
        }
        _ => {}
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use super::MicAuthorization;
    use block2::RcBlock;
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, Bool};
    use objc2_foundation::{NSBundle, NSString};
    use std::sync::mpsc;

    #[link(name = "AVFoundation", kind = "framework")]
    extern "C" {
        /// `AVMediaTypeAudio`（值为 `@"soun"`）。引用它也保证 AVFoundation 被链接进来。
        static AVMediaTypeAudio: &'static NSString;
    }

    /// Info.plist 里麦克风用途说明的键：缺了它调用授权请求会被系统直接杀掉进程。
    const USAGE_DESCRIPTION_KEY: &str = "NSMicrophoneUsageDescription";

    fn capture_device() -> Option<&'static AnyClass> {
        AnyClass::get(c"AVCaptureDevice")
    }

    /// 不弹框查询；拿不到 AVCaptureDevice 时为 `None`。
    pub fn status() -> Option<MicAuthorization> {
        let class = capture_device()?;
        // SAFETY: `+[AVCaptureDevice authorizationStatusForMediaType:]` 收系统常量 NSString，
        // 返回 NSInteger 枚举 AVAuthorizationStatus；只读查询，不弹框。
        let raw: isize =
            unsafe { msg_send![class, authorizationStatusForMediaType: AVMediaTypeAudio] };
        Some(MicAuthorization::from_raw(raw))
    }

    fn has_usage_description() -> bool {
        let key = NSString::from_str(USAGE_DESCRIPTION_KEY);
        NSBundle::mainBundle()
            .objectForInfoDictionaryKey(&key)
            .is_some()
    }

    /// 发起授权请求：未决定时系统弹框，作答后（已作答过时立即）把结果送进返回的通道。
    /// 回调在系统的任意队列上执行，本函数不阻塞；调用方自己决定等多久。
    /// 没有用途说明或拿不到 AVCaptureDevice 时返回 `None`（不请求，避免被系统杀掉）。
    pub fn request() -> Option<mpsc::Receiver<bool>> {
        let class = capture_device()?;
        if !has_usage_description() {
            tracing::warn!(
                target: "voice_input",
                "Info.plist has no NSMicrophoneUsageDescription; skip microphone authorization request"
            );
            return None;
        }
        let (tx, rx) = mpsc::channel();
        let handler = RcBlock::new(move |granted: Bool| {
            let _ = tx.send(granted.as_bool());
        });
        // SAFETY: 类方法，参数为系统常量 NSString 与 `void (^)(BOOL)` block；block 由系统 copy，
        // 之后在任意队列回调一次。本地 RcBlock 随即释放不影响系统持有的副本。
        let _: () = unsafe {
            msg_send![
                class,
                requestAccessForMediaType: AVMediaTypeAudio,
                completionHandler: &*handler
            ]
        };
        Some(rx)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ms(value: u64) -> Duration {
        Duration::from_millis(value)
    }

    #[test]
    fn raw_status_maps_to_av_authorization_status() {
        assert_eq!(
            MicAuthorization::from_raw(0),
            MicAuthorization::NotDetermined
        );
        assert_eq!(MicAuthorization::from_raw(1), MicAuthorization::Restricted);
        assert_eq!(MicAuthorization::from_raw(2), MicAuthorization::Denied);
        assert_eq!(MicAuthorization::from_raw(3), MicAuthorization::Authorized);
        assert_eq!(
            MicAuthorization::from_raw(42),
            MicAuthorization::NotDetermined
        );
    }

    #[test]
    fn privacy_state_only_grants_authorized() {
        assert_eq!(
            privacy_state(Some(MicAuthorization::Authorized)),
            SystemPrivacyState::Granted
        );
        for status in [
            MicAuthorization::NotDetermined,
            MicAuthorization::Restricted,
            MicAuthorization::Denied,
        ] {
            assert_eq!(privacy_state(Some(status)), SystemPrivacyState::NotGranted);
        }
        assert_eq!(privacy_state(None), SystemPrivacyState::Unsupported);
    }

    #[test]
    fn permission_errors_carry_the_permission_code() {
        for status in [MicAuthorization::Denied, MicAuthorization::Restricted] {
            assert!(permission_denied_error(status)
                .starts_with(&format!("{}:", codes::VOICE_INPUT_PERMISSION_DENIED)));
        }
        assert!(request_timeout_error()
            .starts_with(&format!("{}:", codes::VOICE_INPUT_PERMISSION_DENIED)));
        assert_ne!(
            codes::VOICE_INPUT_PERMISSION_DENIED,
            codes::VOICE_INPUT_NO_SPEECH
        );
    }

    #[test]
    fn zero_audio_error_prefers_permission_when_not_authorized() {
        let permission = format!("{}:", codes::VOICE_INPUT_PERMISSION_DENIED);
        assert!(zero_audio_error(Some(MicAuthorization::Denied)).starts_with(&permission));
        assert!(zero_audio_error(Some(MicAuthorization::Restricted)).starts_with(&permission));
        assert!(zero_audio_error(Some(MicAuthorization::NotDetermined)).starts_with(&permission));
        let no_audio = format!("{}:", codes::VOICE_INPUT_NO_AUDIO);
        assert!(zero_audio_error(Some(MicAuthorization::Authorized)).starts_with(&no_audio));
        assert!(zero_audio_error(None).starts_with(&no_audio));
    }

    #[test]
    fn zero_guard_fires_after_continuous_exact_zero_frames() {
        let start = Instant::now();
        let mut guard = ZeroAudioGuard::default();
        assert!(!guard.observe(&[0.0; 480], start));
        assert!(!guard.observe(&[0.0; 480], start + ms(2_999)));
        assert!(guard.observe(&[0.0; 480], start + ZERO_AUDIO_ALERT));
    }

    #[test]
    fn zero_guard_disarms_forever_after_any_real_sample() {
        let start = Instant::now();
        let mut guard = ZeroAudioGuard::default();
        assert!(!guard.observe(&[0.0; 480], start));
        // 很小的底噪也算真实音频。
        assert!(!guard.observe(&[0.0, 1e-7, 0.0], start + ms(1_000)));
        assert!(!guard.observe(&[0.0; 480], start + ms(10_000)));
        assert!(!guard.observe(&[0.0; 480], start + ms(60_000)));
    }

    #[test]
    fn zero_guard_counts_from_the_first_zero_frame() {
        let start = Instant::now() + ms(5_000);
        let mut guard = ZeroAudioGuard::default();
        assert!(!guard.observe(&[], start));
        assert!(!guard.observe(&[-0.0, 0.0], start + ms(1_000)));
        assert!(guard.observe(&[0.0], start + ms(3_000)));
    }

    #[test]
    fn wait_returns_granted_or_denied_from_callback() {
        let (_control_tx, control_rx) = mpsc::channel::<VoiceControl>();
        let (tx, rx) = mpsc::channel();
        tx.send(true).unwrap();
        assert_eq!(
            wait_for_answer(&rx, &control_rx, ms(500), || MicAuthorization::Authorized),
            Answer::Granted
        );
        tx.send(false).unwrap();
        assert_eq!(
            wait_for_answer(&rx, &control_rx, ms(500), || MicAuthorization::Denied),
            Answer::Denied(MicAuthorization::Denied)
        );
        tx.send(false).unwrap();
        assert_eq!(
            wait_for_answer(&rx, &control_rx, ms(500), || MicAuthorization::Restricted),
            Answer::Denied(MicAuthorization::Restricted)
        );
        // 回调说拒绝但复查还是「未决定」：仍按拒绝报。
        tx.send(false).unwrap();
        assert_eq!(
            wait_for_answer(&rx, &control_rx, ms(500), || {
                MicAuthorization::NotDetermined
            }),
            Answer::Denied(MicAuthorization::Denied)
        );
    }

    #[test]
    fn wait_times_out_without_answer() {
        let (_control_tx, control_rx) = mpsc::channel::<VoiceControl>();
        let (_tx, rx) = mpsc::channel::<bool>();
        assert_eq!(
            wait_for_answer(&rx, &control_rx, ms(150), || {
                MicAuthorization::NotDetermined
            }),
            Answer::TimedOut
        );
    }

    #[test]
    fn wait_is_cancelled_by_stop_or_closed_control() {
        let (control_tx, control_rx) = mpsc::channel();
        let (_tx, rx) = mpsc::channel::<bool>();
        control_tx.send(VoiceControl::Activity).unwrap();
        control_tx
            .send(VoiceControl::Stop { emit_final: false })
            .unwrap();
        assert_eq!(
            wait_for_answer(&rx, &control_rx, ms(5_000), || {
                MicAuthorization::NotDetermined
            }),
            Answer::Cancelled
        );
        control_tx
            .send(VoiceControl::Stop { emit_final: true })
            .unwrap();
        assert_eq!(
            wait_for_answer(&rx, &control_rx, ms(5_000), || {
                MicAuthorization::NotDetermined
            }),
            Answer::Cancelled
        );
        drop(control_tx);
        assert_eq!(
            wait_for_answer(&rx, &control_rx, ms(5_000), || {
                MicAuthorization::NotDetermined
            }),
            Answer::Cancelled
        );
    }

    #[test]
    fn wait_falls_back_to_polling_when_callback_channel_drops() {
        let (_control_tx, control_rx) = mpsc::channel::<VoiceControl>();
        let (tx, rx) = mpsc::channel::<bool>();
        drop(tx);
        assert_eq!(
            wait_for_answer(&rx, &control_rx, ms(5_000), || MicAuthorization::Authorized),
            Answer::Granted
        );
        assert_eq!(
            wait_for_answer(&rx, &control_rx, ms(5_000), || MicAuthorization::Denied),
            Answer::Denied(MicAuthorization::Denied)
        );
        assert_eq!(
            wait_for_answer(&rx, &control_rx, ms(150), || {
                MicAuthorization::NotDetermined
            }),
            Answer::TimedOut
        );
    }
}
