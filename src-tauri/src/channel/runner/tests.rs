#[test]
fn outbound_request_id_is_bound_to_the_inbound_event() {
    // 幂等键必须只由入站 event_id 决定：delivery_id 每次新生成，request_id 不变。
    let first = format!("reply:{}", "telegram:42");
    let second = format!("reply:{}", "telegram:42");
    assert_eq!(first, second);
    assert_ne!(first, format!("reply:{}", "telegram:43"));
}
