//! 听写的「这一帧是不是人声」判定：纯逻辑，不碰音频设备与识别器。
//!
//! 证据只有电平：明显高于自适应噪声底才算有声。噪声底用 EMA 跟踪最近的低电平，
//! 只往下快、往上慢——恒定的风扇声会被吸收进底噪，短促的说话不会把底抬高。
//! 断句、开口确认、空闲退出等时间规则在 [`super::segmenter`]。

/// 电平判定「有声」的绝对下限（RMS，已归一到 [0,1]）：低于它一律视为静音，
/// 防止安静环境下噪声底趋近 0 时任何微小抖动都算成说话。
const LEVEL_ABS_FLOOR: f32 = 0.006;
/// 电平需高于噪声底的倍数才算有声。
const LEVEL_OVER_FLOOR_RATIO: f32 = 3.0;
/// 噪声底 EMA 系数：向下跟随快（0.3），向上跟随慢（0.02），这样短促的说话不会把
/// 噪声底抬高、而环境变安静时能很快收敛。
const FLOOR_DOWN_ALPHA: f32 = 0.3;
const FLOOR_UP_ALPHA: f32 = 0.02;
/// 噪声底初值：取普通办公环境的底噪量级，开头几帧即可收敛到实际值。
const INITIAL_NOISE_FLOOR: f32 = 0.02;

#[derive(Debug)]
pub struct VoiceDetector {
    noise_floor: f32,
}

impl Default for VoiceDetector {
    fn default() -> Self {
        Self {
            noise_floor: INITIAL_NOISE_FLOOR,
        }
    }
}

impl VoiceDetector {
    /// 喂入一帧的归一化电平，返回这一帧算不算有声。只有静音帧参与噪声底估计。
    pub fn observe(&mut self, rms: f32) -> bool {
        let voiced = rms > LEVEL_ABS_FLOOR && rms > self.noise_floor * LEVEL_OVER_FLOOR_RATIO;
        if !voiced {
            let alpha = if rms < self.noise_floor {
                FLOOR_DOWN_ALPHA
            } else {
                FLOOR_UP_ALPHA
            };
            self.noise_floor += (rms - self.noise_floor) * alpha;
        }
        voiced
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const QUIET: f32 = 0.003;
    const SPEECH: f32 = 0.2;
    const FAN: f32 = 0.05;
    const SETTLE_FRAMES: usize = 200;

    #[test]
    fn quiet_room_is_silent_and_speech_is_voiced() {
        let mut detector = VoiceDetector::default();
        for _ in 0..SETTLE_FRAMES {
            assert!(!detector.observe(QUIET));
        }
        assert!(detector.observe(SPEECH));
    }

    #[test]
    fn steady_background_noise_is_absorbed_into_the_floor() {
        let mut detector = VoiceDetector::default();
        let voiced = (0..SETTLE_FRAMES).filter(|_| detector.observe(FAN)).count();
        // 开头噪声底还没跟上时可能有几帧算有声，跟上之后同样的电平不再算。
        assert!(!detector.observe(FAN));
        assert!(voiced < SETTLE_FRAMES / 2);
        // 明显高于噪声底的突发仍算有声。
        assert!(detector.observe(SPEECH));
    }

    #[test]
    fn levels_under_the_absolute_floor_never_count() {
        let mut detector = VoiceDetector::default();
        for _ in 0..SETTLE_FRAMES {
            detector.observe(0.0);
        }
        assert!(!detector.observe(LEVEL_ABS_FLOOR));
    }

    #[test]
    fn speech_frames_do_not_raise_the_floor() {
        let mut detector = VoiceDetector::default();
        for _ in 0..SETTLE_FRAMES {
            detector.observe(QUIET);
        }
        for _ in 0..SETTLE_FRAMES {
            assert!(detector.observe(SPEECH));
        }
    }
}
