//! 品牌像素 logo：位图常量与「连接中」逐帧配色（设计稿 §15，生成源 `tui-design/gen/logo.py`，逐格同源）。
//! 一个像素 = 1 列 × 半行，渲染见 `splash::PixelLogo`。

use std::time::Duration;

use super::Tone;

/// 燕子 8×8：L 左半亮面、M 中间折线、R 右半暗面（app-icon.svg 的 8 条矩形）。
pub const MARK: [&str; 8] = [
    "....LM..", "..LLM...", "..LLMR..", "LLLMMRRR", ".LMMMRR.", "...MMR..", "....MRR.", "......RR",
];

/// 像素字，8 行与图标同高。
const FONT: [(char, [&str; 8]); 10] = [
    (
        'S',
        [
            "....", "....", ".###", "#...", ".##.", "...#", "###.", "....",
        ],
    ),
    (
        't',
        [
            "....", "....", ".#..", "####", ".#..", ".#..", "..##", "....",
        ],
    ),
    (
        'a',
        [
            "....", "....", "....", ".###", "#..#", "#..#", ".###", "....",
        ],
    ),
    (
        'b',
        [
            "....", "....", "#...", "###.", "#..#", "#..#", "###.", "....",
        ],
    ),
    (
        'l',
        [
            "....", "....", "##..", ".#..", ".#..", ".#..", ".###", "....",
        ],
    ),
    (
        '_',
        ["...", "...", "...", "...", "...", "...", "...", "###"],
    ),
    (
        'E',
        [
            "....", "....", "####", "#...", "###.", "#...", "####", "....",
        ],
    ),
    (
        'd',
        [
            "....", "....", "...#", ".###", "#..#", "#..#", ".###", "....",
        ],
    ),
    (
        'g',
        [
            "....", "....", "....", ".###", "#..#", ".###", "...#", "###.",
        ],
    ),
    (
        'e',
        [
            "....", "....", "....", ".##.", "####", "#...", ".###", "....",
        ],
    ),
];
/// 官网字标：Stabl + 蓝色下划线光标 + Edge。
const WORD: &str = "Stabl_Edge";
const MARK_GAP: usize = 3;

/// 大号 logo 的字格尺寸（59 列 × 4 行）。
pub const BIG_W: u16 = 59;
pub const BIG_H: u16 = 4;
/// 启动动效 12 fps。
pub const FRAME: Duration = Duration::from_millis(83);
/// 刚点亮的像素先发光几条对角线宽。
const SPARK: usize = 5;
/// 每帧点亮几条对角线。
const STEP: usize = 5;
/// 光带每帧走几条对角线、起点偏移。
const BAND_STEP: usize = 6;
const BAND_OFFSET: usize = 4;
/// 循环段 24 帧（2 s）：光带走 14 帧、歇 10 帧；光标 6 帧亮 / 6 帧灭。
const LOOP_FRAMES: usize = 24;
const BAND_FRAMES: usize = 14;
const BLINK_FRAMES: usize = 6;
/// 图标最大的 x+y（8×8 的右下角）。
const MARK_DIAGONAL: usize = 7;

/// 一个像素：基色，可选「往另一个色退多少」（拖尾、等你时的退色），由 theme 算成颜色。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Px {
    pub tone: Tone,
    pub toward: Option<(Tone, u8)>,
}

impl From<Tone> for Px {
    fn from(tone: Tone) -> Self {
        Self { tone, toward: None }
    }
}

pub type Grid = Vec<Vec<Option<Px>>>;

/// 中号 = 8×8 燕子（4 行），右侧接文字。
pub const MEDIUM_W: u16 = 8;
/// 运行中：状态栏符号从折线色亮到高光再落回，（时长 ms，往高光走的百分比），一圈 900 ms。
const RUN_FRAMES: [(u64, u8); 5] = [(150, 35), (150, 70), (150, 100), (150, 50), (300, 0)];
/// 等你确认：琥珀慢闪，（时长 ms，往状态栏底色退的百分比）。
const WAIT_FRAMES: [(u64, u8); 4] = [(1200, 0), (150, 35), (700, 60), (150, 35)];
/// 连续这么久没人处理就停在常亮。
const WAIT_BLINK_LIMIT: Duration = Duration::from_secs(60);
/// 状态栏品牌符号现在的样子。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SmallState {
    Idle,
    Running,
    Waiting,
}

/// 图标 + 间距 + 像素字拼成的位图（8 行 × 59 列），字母见 [`tone_of`]。
pub fn lockup() -> Vec<Vec<u8>> {
    let mut rows: Vec<Vec<u8>> = MARK
        .iter()
        .map(|r| {
            let mut row = r.as_bytes().to_vec();
            row.extend(std::iter::repeat_n(b'.', MARK_GAP));
            row
        })
        .collect();
    for (i, ch) in WORD.chars().enumerate() {
        let glyph = FONT.iter().find(|(c, _)| *c == ch).map(|(_, g)| g);
        let Some(glyph) = glyph else { continue };
        let fill = if ch == '_' { b'U' } else { b'W' };
        for (y, row) in rows.iter_mut().enumerate() {
            if i > 0 {
                row.push(b'.');
            }
            row.extend(
                glyph[y]
                    .bytes()
                    .map(|b| if b == b'#' { fill } else { b'.' }),
            );
        }
    }
    rows
}

fn tone_of(pixel: u8) -> Option<Tone> {
    match pixel {
        b'L' => Some(Tone::LogoL),
        b'M' => Some(Tone::LogoM),
        b'R' => Some(Tone::LogoR),
        b'W' => Some(Tone::LogoWord),
        b'U' => Some(Tone::LogoCursor),
        _ => None,
    }
}

fn colorize<R: AsRef<[u8]>>(rows: &[R], wait: bool) -> Grid {
    rows.iter()
        .map(|row| {
            row.as_ref()
                .iter()
                .map(|&p| {
                    let tone = tone_of(p)?;
                    let tone = match tone {
                        Tone::LogoL if wait => Tone::WaitL,
                        Tone::LogoM if wait => Tone::WaitM,
                        Tone::LogoR if wait => Tone::WaitR,
                        t => t,
                    };
                    Some(Px::from(tone))
                })
                .collect()
        })
        .collect()
}

/// 静态帧：`dim` 为真时整只灰掉（失败），否则全亮本色。
pub fn still(dim: bool) -> Grid {
    let mut grid = colorize(&lockup(), false);
    if dim {
        grid.iter_mut()
            .flatten()
            .flatten()
            .for_each(|px| *px = Tone::LogoDim.into());
    }
    grid
}

/// 中号：只有 8×8 燕子。
pub fn medium() -> Grid {
    colorize(&MARK, false)
}

/// 按帧表循环：返回第几帧和这一帧还剩多久。
fn cycle(frames: &[u64], elapsed: Duration) -> (usize, Duration) {
    let period: u64 = frames.iter().sum();
    let mut t = (elapsed.as_millis() as u64) % period;
    for (i, &ms) in frames.iter().enumerate() {
        if t < ms {
            return (i, Duration::from_millis(ms - t));
        }
        t -= ms;
    }
    (0, Duration::from_millis(frames[0]))
}

/// 状态栏品牌符号（`✦`）的颜色。原来这里是 8×8 缩成 3×2 的像素小图标，只剩 6 个像素，
/// 认不出燕子，看着像几块残缺的方块（11-25 用户报），所以状态栏只放一个符号，
/// 用颜色表示运行中、等你处理；完整燕子留给启动屏和帮助页。
/// `elapsed` 是进入这个状态多久；`animate` 为假时只换颜色不动。
/// 返回颜色和下一次要重画的时间（不动时 `None`）。
pub fn small(state: SmallState, elapsed: Duration, animate: bool) -> (Px, Option<Duration>) {
    let base = if state == SmallState::Waiting {
        Tone::WaitM
    } else {
        Tone::LogoM
    };
    let still = Px::from(base);
    let toward = |to: Tone, pct: u8| {
        if pct == 0 {
            still
        } else {
            Px {
                tone: base,
                toward: Some((to, pct)),
            }
        }
    };
    if !animate {
        return (still, None);
    }
    match state {
        SmallState::Idle => (still, None),
        SmallState::Running => {
            let times = RUN_FRAMES.map(|(ms, _)| ms);
            let (i, left) = cycle(&times, elapsed);
            (toward(Tone::LogoGlow, RUN_FRAMES[i].1), Some(left))
        }
        SmallState::Waiting if elapsed >= WAIT_BLINK_LIMIT => (still, None),
        SmallState::Waiting => {
            let times = WAIT_FRAMES.map(|(ms, _)| ms);
            let (i, left) = cycle(&times, elapsed);
            let px = toward(Tone::Surface, WAIT_FRAMES[i].1);
            (px, Some(left.min(WAIT_BLINK_LIMIT - elapsed)))
        }
    }
}

/// 逐格点亮要几帧（约 1.2 s）。
fn assemble_frames() -> usize {
    (usize::from(BIG_W) + MARK_DIAGONAL + SPARK).div_ceil(STEP)
}

/// 「连接中」第 `n` 帧：沿对角线逐格点亮；点完还没连上就循环光带扫过 + 光标闪。
pub fn startup(n: usize) -> Grid {
    let assemble = assemble_frames();
    let mut grid = still(false);
    let glow = Some(Px::from(Tone::LogoGlow));
    for (y, row) in lockup().iter().enumerate() {
        for (x, &pixel) in row.iter().enumerate() {
            if pixel == b'.' {
                continue;
            }
            let d = x + y;
            let cell = &mut grid[y][x];
            if n < assemble {
                let wave = (n + 1) * STEP;
                if d >= wave {
                    *cell = Some(Tone::LogoDim.into());
                } else if d + SPARK >= wave {
                    *cell = glow;
                }
                continue;
            }
            let m = (n - assemble) % LOOP_FRAMES;
            let band = (m * BAND_STEP) as isize - BAND_OFFSET as isize;
            if m < BAND_FRAMES && (d as isize - band).abs() <= 1 {
                *cell = glow;
            }
            if pixel == b'U' && (m / BLINK_FRAMES) % 2 == 1 {
                *cell = None;
            }
        }
    }
    grid
}

#[cfg(test)]
#[path = "logo_tests.rs"]
mod tests;
