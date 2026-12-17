//! `theme::logo` 的单测。

use super::*;

#[test]
fn lockup_matches_design_size() {
    let rows = lockup();
    assert_eq!(rows.len(), 8);
    assert!(rows.iter().all(|r| r.len() == usize::from(BIG_W)));
    assert_eq!(usize::from(BIG_H) * 2, rows.len());
}

#[test]
fn startup_lights_up_then_loops() {
    let first = startup(0);
    // 第 0 帧右下角还是灰的，点完之后和全亮帧只差光带和光标。
    assert_eq!(first[7][7], Some(Tone::LogoDim.into()));
    assert_eq!(
        startup(assemble_frames() + BAND_FRAMES)[7][7],
        Some(Tone::LogoR.into())
    );
    assert!(still(true)
        .iter()
        .flatten()
        .flatten()
        .all(|t| t.tone == Tone::LogoDim));
}

#[test]
fn small_mark_runs_and_waits() {
    let ms = Duration::from_millis;
    let (idle, next) = small(SmallState::Idle, ms(0), true);
    assert_eq!((idle, next), (Tone::LogoM.into(), None));
    // 第 2 步：往高光走 70%，这一帧还剩 100 ms；歇的那一拍回到本色。
    let (run, next) = small(SmallState::Running, ms(200), true);
    assert_eq!(run.toward, Some((Tone::LogoGlow, 70)));
    assert_eq!(next, Some(ms(100)));
    assert_eq!(
        small(SmallState::Running, ms(700), true).0,
        Tone::LogoM.into()
    );
    let (wait, _) = small(SmallState::Waiting, ms(1300), true);
    assert_eq!(wait.tone, Tone::WaitM);
    assert_eq!(wait.toward, Some((Tone::Surface, 35)));
    // 60 s 后停在常亮，不再排重画；不动效时只换颜色。
    assert_eq!(small(SmallState::Waiting, ms(61_000), true).1, None);
    assert_eq!(
        small(SmallState::Running, ms(200), false),
        (Tone::LogoM.into(), None)
    );
}
