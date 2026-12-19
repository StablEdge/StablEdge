//! `cpuinfo.rs` 的单元测试（纯函数，各平台都跑）。

use super::super::cpuinfo;
use super::super::judge::judge;
use super::super::tests::headless;
use super::super::types::GraphicsVerdict;

#[test]
fn parses_x86_cpuinfo_first_core_only() {
    let text = "processor\t: 0\nmodel name\t: Intel(R) Xeon(R) Platinum 8375C\n\
                flags\t\t: fpu vme hypervisor sse2\n\nprocessor\t: 1\n\
                model name\t: other\nflags\t\t: fpu\n";
    let facts = cpuinfo::parse(text);
    assert_eq!(
        facts.model.as_deref(),
        Some("Intel(R) Xeon(R) Platinum 8375C")
    );
    assert!(facts.hypervisor);
    assert_eq!(facts.implementer, None);
}

#[test]
fn parses_arm_implementer_and_part() {
    let text = "processor\t: 0\nCPU implementer\t: 0x48\nCPU part\t: 0xd01\n\
                Hardware\t: Kunpeng 920\n";
    let facts = cpuinfo::parse(text);
    assert_eq!(facts.implementer, Some(0x48));
    assert_eq!(facts.part, Some(0xd01));
    assert_eq!(facts.model.as_deref(), Some("Kunpeng 920"));
    assert!(!facts.hypervisor);
}

#[test]
fn parses_loongarch_and_power_model_keys() {
    let loong = cpuinfo::parse(
        "system type\t: generic-loongson-machine\n\
                                Model Name\t: Loongson-3C5000\n",
    );
    assert_eq!(loong.model.as_deref(), Some("Loongson-3C5000"));
    assert_eq!(
        judge(&headless("Loongson-3C5000")).verdict,
        GraphicsVerdict::ServerCpu
    );
    assert_eq!(
        judge(&headless("Loongson-3A6000")).verdict,
        GraphicsVerdict::NoUsableGpu
    );

    let power = cpuinfo::parse("processor\t: 0\ncpu\t\t: POWER9, altivec supported\n");
    assert_eq!(power.model.as_deref(), Some("POWER9, altivec supported"));
}

#[test]
fn model_name_outranks_hardware_regardless_of_order() {
    let facts = cpuinfo::parse("Hardware\t: BCM2835\nmodel name\t: ARMv7 Processor rev 4\n");
    assert_eq!(facts.model.as_deref(), Some("ARMv7 Processor rev 4"));
}
