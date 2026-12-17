//! 画面变化检测：判断"锁定的画面这回是不是真变了、变在哪"，不调模型。
//!
//! # 为什么按格子比亮度
//!
//! 逐像素比对对抗锯齿、字体次像素渲染、阴影都过敏，一张画面重绘一次就到处是 1~2 级的差。
//! 把画面切成 [`CELL_SIZE`] 见方的格子、每格取平均亮度再比，单像素的抖动被平均掉，而一行
//! 新文字（笔画占格子二成左右、对比度上百）仍能把整格的均值拉动几十级。
//!
//! # 什么时候算一次事件
//!
//! 只看"和上一帧比"会在滚动日志、连续打字时每帧都报一次；只看"和基线比"又分不清还在动
//! 还是已经停了。[`ChangeTracker`] 两个都看：和基线比决定**有没有**值得报的变化，和上一帧
//! 比决定**是否已经停下来**。停稳 [`TrackerConfig::settle_frames`] 帧才报，一直不停（滚动
//! 的构建日志）就在 [`TrackerConfig::max_pending_frames`] 帧时强制报一次，免得永远等不到。
//!
//! 光标闪烁、时钟跳秒这类一两格的变化由 [`TrackerConfig::noise_cells`] 吃掉：它们既不算
//! "在动"，也不算"变了"。

/// 一个格子的边长（像素）。
pub const CELL_SIZE: u32 = 16;

/// 一帧画面的格子亮度摘要。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Signature {
    width: u32,
    height: u32,
    cols: u32,
    rows: u32,
    cells: Vec<u8>,
}

impl Signature {
    /// RGBA 像素 → 每格平均亮度。
    pub fn from_rgba(image: &image::RgbaImage) -> Self {
        let (width, height) = image.dimensions();
        let cols = width.div_ceil(CELL_SIZE).max(1);
        let rows = height.div_ceil(CELL_SIZE).max(1);
        let mut sums = vec![0u64; (cols * rows) as usize];
        let mut counts = vec![0u32; (cols * rows) as usize];
        for (x, y, pixel) in image.enumerate_pixels() {
            let [r, g, b, _] = pixel.0;
            let luma = (u64::from(r) * 299 + u64::from(g) * 587 + u64::from(b) * 114) / 1000;
            let index = ((y / CELL_SIZE) * cols + x / CELL_SIZE) as usize;
            sums[index] += luma;
            counts[index] += 1;
        }
        let cells = sums
            .iter()
            .zip(&counts)
            .map(|(sum, count)| (sum / u64::from((*count).max(1))) as u8)
            .collect();
        Self {
            width,
            height,
            cols,
            rows,
            cells,
        }
    }

    pub fn total_cells(&self) -> usize {
        self.cells.len()
    }
}

/// 画面上的一块矩形（像素，左上角为原点）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, specta::Type)]
pub struct PixelRect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

/// 两帧之间的差异。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Diff {
    pub changed_cells: usize,
    pub total_cells: usize,
    /// 所有变化格子的外接矩形；没有变化时为 `None`。
    pub region: Option<PixelRect>,
}

/// 比较两帧。尺寸不同（窗口被拉伸、换了显示器分辨率）时整幅都算变了。
pub fn diff(before: &Signature, after: &Signature, cell_delta: u8) -> Diff {
    if (before.width, before.height) != (after.width, after.height) {
        return Diff {
            changed_cells: after.total_cells(),
            total_cells: after.total_cells(),
            region: Some(PixelRect {
                x: 0,
                y: 0,
                width: after.width,
                height: after.height,
            }),
        };
    }
    let mut changed = 0usize;
    let mut bounds: Option<(u32, u32, u32, u32)> = None;
    for (index, (old, new)) in before.cells.iter().zip(&after.cells).enumerate() {
        if old.abs_diff(*new) < cell_delta {
            continue;
        }
        changed += 1;
        let col = index as u32 % after.cols;
        let row = index as u32 / after.cols;
        bounds = Some(match bounds {
            None => (col, row, col, row),
            Some((left, top, right, bottom)) => {
                (left.min(col), top.min(row), right.max(col), bottom.max(row))
            }
        });
    }
    let region = bounds.map(|(left, top, right, bottom)| {
        let x = left * CELL_SIZE;
        let y = top * CELL_SIZE;
        PixelRect {
            x,
            y,
            width: ((right + 1) * CELL_SIZE).min(after.width) - x,
            height: ((bottom + 1) * CELL_SIZE).min(after.height) - y,
        }
    });
    Diff {
        changed_cells: changed,
        total_cells: after.total_cells(),
        region,
    }
}

/// 变化检测的阈值。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TrackerConfig {
    /// 一格平均亮度至少变多少级（0~255）才算这格变了。
    pub cell_delta: u8,
    /// 不超过这么多格的变化当噪声（光标闪烁、跳秒）。
    pub noise_cells: usize,
    /// 停稳多少帧才报。
    pub settle_frames: u32,
    /// 一直在动时，最多攒多少帧就强制报一次。
    pub max_pending_frames: u32,
}

impl Default for TrackerConfig {
    fn default() -> Self {
        Self {
            cell_delta: 12,
            noise_cells: 2,
            settle_frames: 2,
            max_pending_frames: 10,
        }
    }
}

/// 一次值得交给 agent 的画面变化。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChangeEvent {
    /// 相对上次报出时（或开始锁定时）的变化范围。
    pub region: PixelRect,
    pub changed_cells: usize,
    pub total_cells: usize,
    /// 画面还在动、因为攒够了帧数才报出的。
    pub forced: bool,
}

/// 逐帧喂入，攒出 [`ChangeEvent`]。
#[derive(Debug)]
pub struct ChangeTracker {
    config: TrackerConfig,
    baseline: Option<Signature>,
    previous: Option<Signature>,
    pending_frames: u32,
    quiet_frames: u32,
}

impl ChangeTracker {
    pub fn new(config: TrackerConfig) -> Self {
        Self {
            config,
            baseline: None,
            previous: None,
            pending_frames: 0,
            quiet_frames: 0,
        }
    }

    /// 喂一帧。第一帧只当基线，永远不报。
    pub fn observe(&mut self, frame: Signature) -> Option<ChangeEvent> {
        let Some(baseline) = &self.baseline else {
            self.baseline = Some(frame.clone());
            self.previous = Some(frame);
            return None;
        };
        let accumulated = diff(baseline, &frame, self.config.cell_delta);
        let moving = self.previous.as_ref().is_some_and(|previous| {
            diff(previous, &frame, self.config.cell_delta).changed_cells > self.config.noise_cells
        });
        self.previous = Some(frame.clone());
        if accumulated.changed_cells <= self.config.noise_cells {
            self.pending_frames = 0;
            self.quiet_frames = 0;
            return None;
        }
        self.pending_frames += 1;
        self.quiet_frames = if moving { 0 } else { self.quiet_frames + 1 };
        let settled = self.quiet_frames >= self.config.settle_frames;
        if !settled && self.pending_frames < self.config.max_pending_frames {
            return None;
        }
        self.baseline = Some(frame);
        self.pending_frames = 0;
        self.quiet_frames = 0;
        Some(ChangeEvent {
            region: accumulated.region?,
            changed_cells: accumulated.changed_cells,
            total_cells: accumulated.total_cells,
            forced: !settled,
        })
    }

    /// 换了锁定目标或恢复锁定时调用：下一帧重新当基线。
    pub fn reset(&mut self) {
        self.baseline = None;
        self.previous = None;
        self.pending_frames = 0;
        self.quiet_frames = 0;
    }
}

#[cfg(test)]
#[path = "change/tests.rs"]
mod tests;
