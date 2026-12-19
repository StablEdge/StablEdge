# vendor/

经 `Cargo.toml` 的 `[patch.crates-io]` 替换的第三方 crate 副本。每个副本只允许最小改动，
并在这里登记原因与移除条件。不要在副本里做任何与登记原因无关的修改。

## libspa 0.10.1

- 来源：crates.io `libspa 0.10.1` 原样复制（版本必须与 `Cargo.lock` 里 `pipewire 0.10.x` 依赖的 libspa 一致）。只在
  Linux 上编译（专注取帧 portal 后端经 `pipewire::spa` 使用）。
- 改动（均带 `StablEdge patch` 注释，与头文件版本无关，新旧头文件下行为都和上游一致）：
  - `src/param/video/raw.rs`：`VideoInfoRaw::new` 由结构体字面量改为全零再设 `format` / `interlace_mode`；
    `flags()` / `set_flags()` 改为 `v0_3_62` 特性下才有（Debug 输出去掉 `flags`）；`modifier` 读写改用 `as` 转换。
  - `src/buffer/meta.rs`：`MetaRegion::is_valid` 与 `MetaVideoDamage` 的首个区域改用 Rust 写出的等价定义，
    不再调 `spa_meta_region_is_valid` / `spa_meta_first`。
- 原因：上游不分头文件版本地用了 `spa_video_info_raw.flags`（老头文件没有）、按 `u64` 读写 `modifier`（老头文件是
  `int64_t`），并调用老头文件里还是宏、bindgen 生成不了绑定的两个函数。出包镜像是 Ubuntu 22.04（PipeWire 0.3.48，
  支持的最老系统），libspa 在那里报 7 个编译错误。0.7.2、0.8.0、0.9.2 的同一处代码相同，降版本没有用。
- 移除条件：上游 pipewire-rs 让 libspa 能在 0.3.48 的头文件下编译（或我们不再支持 Ubuntu 22.04）后，升级到那个
  版本并删除本目录与 `Cargo.toml` 中的 `libspa` 一行。升级 pipewire 时若 libspa 版本变了，cargo 会给出
  `patch was not used` 警告，此时需按新版本重新复制并重做同样改动。

## rappct 0.13.3

- 来源：crates.io `rappct 0.13.3` 复制（版本必须与 `Cargo.toml` 里的 `rappct = "0.13.3"` 一致）。
- 改动：`src/launch/mod.rs` 的 `LaunchOptions` 加 `creation_flags: u32`（默认 0），OR 进 `CreateProcessW`。
- 原因：上游启动 AppContainer 进程时不带 `CREATE_NO_WINDOW`，GUI 宿主拉起的沙箱 node / python Worker
  弹出可见控制台窗口（0.4.6 发版阻塞，0.4.5 线上同样受影响）。
- 来源文件清单、升级注意事项与移除条件见 [`rappct/VENDOR.md`](rappct/VENDOR.md)。

## tao 0.34.8

- 来源：crates.io `tao 0.34.8` 原样复制（版本必须与 `Cargo.lock` 里 tauri-runtime-wry 依赖的 tao 一致）。
- 改动：`src/platform_impl/windows/event_loop/runner.rs` 的 `EventLoopRunnerShared` 由 `Rc` 改为 `Arc`，
  `src/platform_impl/windows/event_loop.rs` 中对应的 `Rc::new` 改为 `Arc::new`。改动处带 `StablEdge patch` 注释。
- 原因：上游 [tauri#15408](https://github.com/tauri-apps/tauri/issues/15408)（重复项 #15793、同类 #15785）。
  tauri-runtime-wry 的 `Context` / `DispatcherMainThreadContext` 声明了 `unsafe impl Send/Sync`，却按值持有
  tao 的 `EventLoopWindowTarget`（内含该 `Rc`）；IPC 自定义协议回调、async command、`AppHandle` 克隆会在
  tokio / WebView2 回调线程上 clone/drop 它。非原子计数丢失更新后 runner 被提前释放，宿主出现
  `0xC0000374` 堆损坏、`0xC000001D`（计数溢出）等闪退，崩溃点随机。
- 局限：只让引用计数变为原子，`EventLoopRunner` 内部的 `Cell` 仍只应在主线程访问；能消除已知的计数竞态，
  不是完整的 soundness 修复。
- 移除条件：上游合并 [tauri PR #15411](https://github.com/tauri-apps/tauri/pull/15411) 或等效修复并升级到包含它的
  tauri-runtime-wry 后，删除本目录与 `Cargo.toml` 中的 `[patch.crates-io]` 段。
- 升级 tauri 时：若 tauri-runtime-wry 依赖的 tao 版本变化，cargo 会因版本不匹配不再应用本 patch（并给出
  `patch was not used` 警告），此时需按新版本重新复制并重做同样改动，或确认上游已修复后删除。

### 改动二：最小化时窗口尺寸不再回绕（最小化即闪退）

- 改动（均带 `StablEdge patch` 注释）：
  - `src/platform_impl/windows/util.rs` 新增纯函数 `apply_client_insets(rect, insets)`、`rect_extent(lo, hi)`，
    以及 `#[cfg(test)] mod stabledge_patch_tests`（负数、0、正常值、i32 极值）。
  - `src/platform_impl/windows/event_loop.rs`（子类过程）与 `src/platform_impl/windows/window.rs`（建窗期
    `window_proc`）的 `WM_NCCALCSIZE`：带阴影无边框窗口扣 inset 时改用 `apply_client_insets`，结果不再出现
    `right < left` / `bottom < top`。矩形不小于 inset 时结果与上游完全相同，正常显示的无边框窗口几何（以及透明、
    无黑边的表现）不变；只有比自身边框还小的矩形（最小化过程中的那个）会收成空 client 区。
  - `src/platform_impl/windows/window.rs` 的 `inner_size` / `outer_size`，以及 `event_loop.rs` `WM_DPICHANGED`
    里的旧 client 尺寸：`(hi - lo) as u32` 改为 `rect_extent`，负值按 0 处理。
- 原因：主窗口无边框 + 透明 + 阴影。最小化（含 Win+D）时 Windows 给出的最小化矩形比左右 inset 之和还窄，上游
  扣完 inset 得到负宽度的 client rect（实测 -15 / -21 / -19，高只剩 23～26），`inner_size` 把它 `as u32`
  成 4294967281 一类的值；tauri-runtime-wry 2.10.1 `window/windows.rs` 的 `draw_surface` 用 `NonZeroU32`
  拦不住，`surface.resize(..).unwrap()` 拿到 softbuffer `SizeOutOfRange` 在主线程 panic，整个程序退出。
  宽度改为 0 后 `draw_surface` 直接跳过绘制。
- 上游：未找到对应 issue（tauri / tao 以 `SizeOutOfRange`、最小化 + `inner_size` 检索均无结果）。
- 移除条件：上游 tao 在 `WM_NCCALCSIZE` 不再把 client rect 扣成负数，且 `inner_size` / `outer_size` 不再对负差值
  直接 `as u32`（或 tauri-runtime-wry 的 `draw_surface` 不再 unwrap `resize` / `buffer_mut`）后撤销本改动；
  整个副本要等上面 `Rc` → `Arc` 的移除条件也满足才能删。重新复制 tao 时两项改动都要重做。
- 单测：tao 不是本工作区成员，在 `src-tauri` 下 `cargo test -p tao` 不会跑它的单测，需以 vendor 目录为根单独跑：
  `cargo test --manifest-path src-tauri/vendor/tao/Cargo.toml --lib stabledge_patch_tests`（建议加
  `--target-dir` 指到已忽略的 target 目录，避免在 vendor 下生成 `target/`）。
- 未 vendor tauri-runtime-wry：它与 tauri 同步发版，每次升级 tauri 都要重新复制，维护成本高；上面的改动已经
  让 `draw_surface` 拿不到回绕尺寸。若以后仍见 `draw_surface` 里的 unwrap 崩溃，再评估。
