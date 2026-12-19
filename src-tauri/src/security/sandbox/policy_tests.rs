use super::{group_memory_bytes, SANDBOX_DEFAULT_MEMORY_BYTES};

const MIB: u64 = 1024 * 1024;

#[test]
fn group_memory_is_four_times_the_per_process_limit_plus_headroom() {
    let per_process = u64::try_from(SANDBOX_DEFAULT_MEMORY_BYTES).expect("fits");
    assert_eq!(per_process, 512 * MIB);
    assert_eq!(group_memory_bytes(per_process), 2112 * MIB);
    assert_eq!(group_memory_bytes(0), 64 * MIB);
}

#[test]
fn group_memory_stops_at_the_largest_value_instead_of_overflowing() {
    assert_eq!(group_memory_bytes(u64::MAX), u64::MAX);
    assert_eq!(group_memory_bytes(u64::MAX / 4 + 1), u64::MAX);
    // 乘得下、加不下的那一段也一样。
    assert_eq!(group_memory_bytes(u64::MAX / 4), u64::MAX);
}
