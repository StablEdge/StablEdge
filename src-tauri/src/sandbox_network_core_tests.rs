use super::*;

#[test]
fn status_shape_is_stable() {
    let status = SandboxNetworkStatus {
        supported: true,
        development_mode: false,
        installed: true,
        healthy: false,
        outdated: true,
        requires_setup: true,
    };
    let value = serde_json::to_value(status).unwrap();
    assert_eq!(value["requiresSetup"], true);
    assert_eq!(value["outdated"], true);
    assert_eq!(value["developmentMode"], false);
}

#[test]
fn actions_round_trip_their_wire_literals() {
    for action in [
        SandboxNetworkAction::Install,
        SandboxNetworkAction::Repair,
        SandboxNetworkAction::Remove,
    ] {
        assert_eq!(SandboxNetworkAction::parse(action.as_str()), Some(action));
    }
    assert_eq!(SandboxNetworkAction::INSTALL, "install");
    assert_eq!(SandboxNetworkAction::REPAIR, "repair");
    assert_eq!(SandboxNetworkAction::REMOVE, "remove");
    assert_eq!(SandboxNetworkAction::parse("Install"), None);
    assert_eq!(SandboxNetworkAction::parse(""), None);
}
