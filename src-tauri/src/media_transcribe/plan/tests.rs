use super::*;

const SERVICE_MAX: u64 = 209_715_200;
const HOUR: f64 = 3_600.0;

fn formats(list: &[&str]) -> Option<Vec<String>> {
    Some(list.iter().map(|s| (*s).to_string()).collect())
}

#[test]
fn no_constraints_uses_opus_and_one_segment_for_short_media() {
    let plan = plan(90.0, SERVICE_MAX, &ModelLimits::default()).unwrap();
    assert_eq!(plan.format, UploadFormat::Opus);
    assert_eq!(plan.segment_count, 1);
    // 只有一段也加余量：切点正好等于时长时，编码器补的尾巴会另成一段。
    assert_eq!(plan.segment_seconds, 90.0 + SEGMENT_TAIL_SLACK_SECS);
    assert_eq!(plan.max_segment_bytes, SERVICE_MAX);
}

#[test]
fn empty_format_list_means_unconstrained() {
    assert_eq!(choose_format(Some(&[])), Some(UploadFormat::Opus));
    assert_eq!(choose_format(None), Some(UploadFormat::Opus));
}

#[test]
fn format_falls_back_by_preference_and_ignores_case() {
    let declared = formats(&["WAV", "mp3", "flac"]).unwrap();
    assert_eq!(choose_format(Some(&declared)), Some(UploadFormat::Flac));
    let only_wav = formats(&[" wav "]).unwrap();
    assert_eq!(choose_format(Some(&only_wav)), Some(UploadFormat::Wav));
}

#[test]
fn format_unsupported_when_nothing_matches() {
    let limits = ModelLimits {
        formats: formats(&["mp3", "m4a"]),
        ..ModelLimits::default()
    };
    assert_eq!(
        plan(60.0, SERVICE_MAX, &limits),
        Err(PlanError::FormatUnsupported)
    );
}

#[test]
fn long_media_is_split_evenly_under_default_segment_cap() {
    let plan = plan(2.5 * HOUR, SERVICE_MAX, &ModelLimits::default()).unwrap();
    assert_eq!(plan.segment_count, 3);
    assert!((plan.segment_seconds - (3_000.0 + SEGMENT_TAIL_SLACK_SECS)).abs() < 1e-6);
    // 各段加起来盖得住全长，尾巴不会另成一段。
    assert!(plan.segment_seconds * plan.segment_count as f64 > 2.5 * HOUR);
}

#[test]
fn exact_multiple_gets_an_extra_segment_instead_of_exceeding_the_limit() {
    // 两小时正好是默认段长的 2 倍：加上余量会超上限，改切 3 段。
    let plan = plan(2.0 * HOUR, SERVICE_MAX, &ModelLimits::default()).unwrap();
    assert_eq!(plan.segment_count, 3);
    assert!(plan.segment_seconds <= DEFAULT_MAX_SEGMENT_SECONDS);
}

#[test]
fn model_duration_limit_splits_with_safety_margin() {
    let limits = ModelLimits {
        max_duration_secs: Some(600.0),
        ..ModelLimits::default()
    };
    let plan = plan(1_200.0, SERVICE_MAX, &limits).unwrap();
    // 600 × 0.95 = 570 秒一段 → 1200 秒要 3 段，每段 400 秒。
    assert_eq!(plan.segment_count, 3);
    assert!(plan.segment_seconds <= 600.0 * SEGMENT_SECONDS_SAFETY_RATIO);
}

#[test]
fn byte_limit_uses_the_smaller_of_model_and_service() {
    let limits = ModelLimits {
        max_bytes: ModelLimits::bytes_from_megabytes(Some(5.0)),
        formats: formats(&["wav"]),
        ..ModelLimits::default()
    };
    let plan = plan(600.0, SERVICE_MAX, &limits).unwrap();
    assert_eq!(plan.max_segment_bytes, 5 * 1_048_576);
    let estimated = plan.segment_seconds * UploadFormat::Wav.bytes_per_second();
    assert!(estimated <= plan.max_segment_bytes as f64);
    assert!(plan.segment_count > 1);
}

#[test]
fn tiny_limits_never_go_below_minimum_segment() {
    let limits = ModelLimits {
        max_duration_secs: Some(1.0),
        ..ModelLimits::default()
    };
    let plan = plan(600.0, SERVICE_MAX, &limits).unwrap();
    assert!(plan.segment_seconds >= MIN_SEGMENT_SECONDS - 1e-6);
    // 正好 10 倍下限：多切一段会短于下限，所以不多切，只超余量那 1 秒。
    assert_eq!(plan.segment_count, 10);
    assert!((plan.segment_seconds - (MIN_SEGMENT_SECONDS + SEGMENT_TAIL_SLACK_SECS)).abs() < 1e-6);
}

#[test]
fn invalid_or_excessive_duration_is_rejected() {
    let none = ModelLimits::default();
    assert_eq!(
        plan(0.0, SERVICE_MAX, &none),
        Err(PlanError::InvalidDuration)
    );
    assert_eq!(
        plan(f64::NAN, SERVICE_MAX, &none),
        Err(PlanError::InvalidDuration)
    );
    assert_eq!(
        plan(MAX_MEDIA_SECONDS + 1.0, SERVICE_MAX, &none),
        Err(PlanError::TooLong {
            max_seconds: MAX_MEDIA_SECONDS
        })
    );
}

#[test]
fn megabyte_conversion_ignores_non_positive_values() {
    assert_eq!(ModelLimits::bytes_from_megabytes(None), None);
    assert_eq!(ModelLimits::bytes_from_megabytes(Some(0.0)), None);
    assert_eq!(ModelLimits::bytes_from_megabytes(Some(-1.0)), None);
    assert_eq!(
        ModelLimits::bytes_from_megabytes(Some(1.0)),
        Some(1_048_576)
    );
}
