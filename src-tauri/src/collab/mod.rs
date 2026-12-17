//! 团队协作（UB `collab` 同步域）：同事转发 shares。

// 同事转发只属于团队版（Q-604 乙：Me 公开树整剥）。
#[cfg(not(feature = "me"))]
pub mod share;
