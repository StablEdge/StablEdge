//! 硬件探测与 CPU/GPU 推荐。
//!
//! **零新增依赖**：唯一决定能不能用 GPU 的事实是"有没有可用的 NVIDIA 驱动"，
//! 而 `nvidia-smi` 恰好只在驱动装好时才存在且可执行——它的成败本身就是最准的信号，
//! 比引入 nvml/wmi 去读一堆型号字段更贴近这个判断。CPU 侧只取逻辑核心数
//! （`available_parallelism`，标准库），够用来提示"CPU 模式会有多慢"。
//!
//! **门槛来自插件声明**：多少显存算够、GPU 依赖比 CPU 多下多少，是各个模型自己的
//! 事实。宿主留一个常量在这里，等于让第二个插件拿到按第一个插件标定的推荐。
//!
//! 这个推荐不是装饰：它决定装哪一路依赖，也决定启动时带不带 GPU 专属参数。

use std::process::Stdio;
use std::time::Duration;

use serde::Serialize;
use tokio::process::Command;

use super::AiRuntimeSpec;

/// `nvidia-smi` 的执行上限。驱动异常时它可能长时间无响应，不能拖住配置页。
const PROBE_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct GpuInfo {
    pub name: String,
    pub vram_mib: u64,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct HardwareReport {
    pub gpus: Vec<GpuInfo>,
    pub cpu_threads: u32,
    /// `gpu` 或 `cpu`。UI 据此预选，但用户可以改。
    pub recommended: String,
    /// 推荐理由（已本地化的短句，逐条展示）。
    pub reasons: Vec<String>,
    /// 该平台是否可能有 CUDA。macOS 恒为 false，用于把"没检测到 N 卡"解释成
    /// "这个平台本来就没有"而不是"你的驱动坏了"。
    pub cuda_possible: bool,
}

/// 探测硬件并按声明的门槛给出推荐。任何探测失败都退化为"推荐 CPU"，绝不因此
/// 挡住安装。
pub async fn probe(spec: &AiRuntimeSpec) -> HardwareReport {
    let min_vram_mib = spec.min_vram_mib();
    let cpu_threads = std::thread::available_parallelism()
        .map(|value| value.get() as u32)
        .unwrap_or(1);
    let cuda_possible = cfg!(any(target_os = "windows", target_os = "linux"));
    let gpus = if cuda_possible {
        query_nvidia().await
    } else {
        Vec::new()
    };
    let best_vram = gpus.iter().map(|gpu| gpu.vram_mib).max().unwrap_or(0);
    let mut reasons = Vec::new();
    // 显存门槛可以声明成 0（不吃显存的运行时），此时"有没有卡"才是判据——只比
    // 大小的话，零显存也会满足零门槛。
    let recommended = if !gpus.is_empty() && best_vram >= min_vram_mib {
        reasons.push(format!(
            "检测到 NVIDIA 显卡（{best_vram} MiB 显存），可用 GPU 加速"
        ));
        "gpu"
    } else {
        if !cuda_possible {
            reasons.push("当前平台没有 CUDA 支持，只能使用 CPU".to_owned());
        } else if gpus.is_empty() {
            reasons.push("未检测到可用的 NVIDIA 显卡或驱动".to_owned());
        } else {
            reasons.push(format!(
                "显卡显存 {best_vram} MiB，低于该运行时所需的 {min_vram_mib} MiB"
            ));
        }
        let saved = spec.install_gib_delta();
        reasons.push(if saved > 0 {
            format!(
                "CPU 模式可用但明显更慢（当前 {cpu_threads} 个逻辑核心），且省下约 {saved} GB 依赖"
            )
        } else {
            format!("CPU 模式可用但明显更慢（当前 {cpu_threads} 个逻辑核心）")
        });
        "cpu"
    };
    HardwareReport {
        gpus,
        cpu_threads,
        recommended: recommended.to_owned(),
        reasons,
        cuda_possible,
    }
}

/// 用 `nvidia-smi` 列出显卡。命令不存在 / 非零退出 / 超时都当作"没有可用 GPU"。
async fn query_nvidia() -> Vec<GpuInfo> {
    let mut command = Command::new("nvidia-smi");
    command
        .arg("--query-gpu=name,memory.total")
        .arg("--format=csv,noheader,nounits")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    crate::process::no_window::apply_tokio(&mut command);
    let output = match tokio::time::timeout(PROBE_TIMEOUT, command.output()).await {
        Ok(Ok(output)) if output.status.success() => output,
        Ok(Ok(output)) => {
            tracing::debug!(target: "ai_runtime", status = %output.status, "nvidia-smi failed");
            return Vec::new();
        }
        Ok(Err(error)) => {
            tracing::debug!(target: "ai_runtime", %error, "nvidia-smi not available");
            return Vec::new();
        }
        Err(_) => {
            tracing::warn!(target: "ai_runtime", "nvidia-smi timed out");
            return Vec::new();
        }
    };
    parse_nvidia_csv(&String::from_utf8_lossy(&output.stdout))
}

/// 解析 `name, memory.total` 两列 CSV。显存解析不出来的行直接丢弃——宁可少报一张卡
/// 也不要把 0 显存当成"有 GPU"。
fn parse_nvidia_csv(text: &str) -> Vec<GpuInfo> {
    text.lines()
        .filter_map(|line| {
            let (name, vram) = line.rsplit_once(',')?;
            let vram_mib = vram.trim().parse().ok()?;
            let name = name.trim();
            (!name.is_empty()).then(|| GpuInfo {
                name: name.to_owned(),
                vram_mib,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_nvidia_output() {
        let gpus =
            parse_nvidia_csv("NVIDIA GeForce RTX 4070 Laptop GPU, 8188\nNVIDIA A100, 40960\n");
        assert_eq!(gpus.len(), 2);
        assert_eq!(gpus[0].name, "NVIDIA GeForce RTX 4070 Laptop GPU");
        assert_eq!(gpus[0].vram_mib, 8188);
        assert_eq!(gpus[1].vram_mib, 40960);
    }

    /// 显卡名里含逗号时按最后一个逗号切分，名字不能被截断。
    #[test]
    fn splits_on_the_last_comma_only() {
        let gpus = parse_nvidia_csv("Fancy GPU, Ti, 12288\n");
        assert_eq!(gpus[0].name, "Fancy GPU, Ti");
        assert_eq!(gpus[0].vram_mib, 12288);
    }

    #[test]
    fn drops_unparsable_rows() {
        assert!(parse_nvidia_csv("\n\n").is_empty());
        assert!(parse_nvidia_csv("No devices were found\n").is_empty());
        assert!(parse_nvidia_csv("GPU, [N/A]\n").is_empty());
    }

    #[tokio::test]
    async fn probe_never_fails_and_always_recommends_something() {
        let spec = super::super::tests::sample_spec();
        let report = probe(&spec).await;
        assert!(report.cpu_threads >= 1);
        assert!(matches!(report.recommended.as_str(), "gpu" | "cpu"));
        assert!(!report.reasons.is_empty());
        // 没有 GPU 时不得推荐 GPU；显存过声明门槛时不得推荐 CPU。
        let best = report
            .gpus
            .iter()
            .map(|gpu| gpu.vram_mib)
            .max()
            .unwrap_or(0);
        assert_eq!(
            report.recommended == "gpu",
            !report.gpus.is_empty() && best >= spec.min_vram_mib()
        );
    }

    /// 门槛高到没有消费级显卡够得着时必须退回 CPU：推荐读的是声明，不是宿主里
    /// 的某个默认值。
    #[tokio::test]
    async fn an_unreachable_vram_threshold_forces_cpu() {
        let mut declaration = super::super::tests::sample_declaration();
        declaration.hardware.min_vram_gib = 512;
        let spec = AiRuntimeSpec::for_tests("com.example.huge", declaration);
        assert_eq!(probe(&spec).await.recommended, "cpu");
    }
}
