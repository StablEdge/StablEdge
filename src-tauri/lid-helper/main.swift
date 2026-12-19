// 合盖继续工作的后台助手（macOS 专属，保护清单 §47）。
//
// 以 LaunchDaemon（root）身份运行，由 App 用 SMAppService 注册。它是唯一能改
// `SleepDisabled`（等同 `pmset disablesleep`）的一方；App 只通过 XPC 把开关和阈值告诉它。
//
// 安全与兜底：
// - 只接受与自己同一开发者团队签名、identifier 等于所在 .app 的进程连接（XPC 对端签名要求）；
//   拿不到自己的团队号（未正式签名）时拒绝一切连接。
// - 至少有一个已连接、开关打开、30 秒内报过平安的 App，才让 Mac 合盖不睡；App 退出、崩溃、
//   卡死，或用电池时电量低于阈值、Mac 过热，都立刻恢复睡眠。
// - 只恢复自己关掉的睡眠：开启前睡眠已被别人（如用户自己 `pmset disablesleep 1`）关掉时不接管。
//   关掉时在磁盘上留标记，助手异常退出后下次启动（开机 RunAtLoad / 崩溃后 launchd 拉起）先复位。
// - 收到 SIGTERM（卸载、系统关机）先恢复睡眠再退出；空闲 60 秒且没有关着睡眠时正常退出，
//   之后有 App 连接再由 launchd 按需拉起。

import Foundation
import IOKit.ps
import IOKit.pwr_mgt
import Security
import os

let log = Logger(subsystem: "com.stabledge.lidhelper", category: "main")

let heartbeatTimeout: TimeInterval = 30
let tickInterval: TimeInterval = 5
let idleExitAfter: TimeInterval = 60
let sleepDisabledKey = "SleepDisabled"

// MARK: - 身份

/// 所在 .app 的 bundle identifier（助手在 `X.app/Contents/MacOS/` 下，Bundle.main 即该 .app）。
func appBundleIdentifier() -> String? {
    let url = Bundle.main.bundleURL
    guard url.pathExtension == "app" else { return nil }
    return Bundle(url: url)?.bundleIdentifier
}

/// 自己签名里的团队号；ad-hoc / 未签名时为 nil。
func ownTeamIdentifier() -> String? {
    var code: SecCode?
    guard SecCodeCopySelf([], &code) == errSecSuccess, let code else { return nil }
    var staticCode: SecStaticCode?
    guard SecCodeCopyStaticCode(code, [], &staticCode) == errSecSuccess, let staticCode else { return nil }
    var info: CFDictionary?
    guard SecCodeCopySigningInformation(staticCode, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess,
          let dict = info as? [String: Any] else { return nil }
    return dict[kSecCodeInfoTeamIdentifier as String] as? String
}

// MARK: - 电源

func systemSleepDisabled() -> Bool {
    guard let settings = IOPMCopySystemPowerSettings() as? [String: Any] else { return false }
    if let flag = settings[sleepDisabledKey] as? Bool { return flag }
    return (settings[sleepDisabledKey] as? NSNumber)?.boolValue ?? false
}

@discardableResult
func setSystemSleepDisabled(_ disabled: Bool) -> Bool {
    let value: CFBoolean = disabled ? kCFBooleanTrue : kCFBooleanFalse
    let result = IOPMSetSystemPowerSetting(sleepDisabledKey as CFString, value)
    if result != kIOReturnSuccess {
        log.error("IOPMSetSystemPowerSetting(\(disabled)) failed: \(result)")
        return false
    }
    return true
}

struct PowerReading {
    var hasBattery = false
    var percent = -1
    var onAC = true
}

func readPower() -> PowerReading {
    var out = PowerReading()
    guard let info = IOPSCopyPowerSourcesInfo()?.takeRetainedValue(),
          let list = IOPSCopyPowerSourcesList(info)?.takeRetainedValue() as? [CFTypeRef] else { return out }
    for source in list {
        guard let desc = IOPSGetPowerSourceDescription(info, source)?.takeUnretainedValue() as? [String: Any],
              (desc[kIOPSTypeKey] as? String) == kIOPSInternalBatteryType else { continue }
        let current = desc[kIOPSCurrentCapacityKey] as? Int ?? 0
        let maximum = desc[kIOPSMaxCapacityKey] as? Int ?? 100
        out.hasBattery = true
        out.percent = maximum > 0 ? min(100, current * 100 / maximum) : current
        out.onAC = (desc[kIOPSPowerSourceStateKey] as? String) == kIOPSACPowerValue
        break
    }
    return out
}

func thermalLevel() -> Int {
    switch ProcessInfo.processInfo.thermalState {
    case .nominal: return 0
    case .fair: return 1
    case .serious: return 2
    case .critical: return 3
    @unknown default: return 0
    }
}

// MARK: - 状态

struct ClientConfig {
    var enabled = false
    var batteryThreshold = 20
    var thermalGuard = true
}

final class Client {
    let connection: xpc_connection_t
    var config = ClientConfig()
    var lastSeen = Date()
    init(connection: xpc_connection_t) { self.connection = connection }
}

final class Helper {
    let label: String
    let markerURL: URL
    var clients: [ObjectIdentifier: Client] = [:]
    /// 是我们把睡眠关掉的（恢复时只撤销自己的改动）。
    var ownsSleepDisabled = false
    var state = "off"
    var power = PowerReading()
    var thermal = 0
    var idleSince = Date()

    init(label: String) {
        self.label = label
        markerURL = URL(fileURLWithPath: "/Library/Application Support/\(label)/sleep-disabled")
    }

    /// 上次异常退出时留下的「睡眠被我们关掉」标记：先复位。
    func recoverFromPreviousRun() {
        guard FileManager.default.fileExists(atPath: markerURL.path) else { return }
        log.notice("found stale marker, restoring sleep")
        setSystemSleepDisabled(false)
        try? FileManager.default.removeItem(at: markerURL)
    }

    func evaluate() {
        let now = Date()
        power = readPower()
        thermal = thermalLevel()
        let live = clients.values
            .filter { $0.config.enabled && now.timeIntervalSince($0.lastSeen) < heartbeatTimeout }
            .max { $0.lastSeen < $1.lastSeen }
        if let config = live?.config {
            if config.thermalGuard && thermal >= 2 {
                state = "paused_thermal"
            } else if power.hasBattery && !power.onAC && config.batteryThreshold > 0
                        && power.percent >= 0 && power.percent < config.batteryThreshold {
                state = "paused_battery"
            } else {
                state = "active"
            }
        } else {
            state = "off"
        }
        apply(keepAwake: state == "active")
        if !clients.isEmpty || ownsSleepDisabled { idleSince = now }
    }

    func apply(keepAwake: Bool) {
        if keepAwake && !ownsSleepDisabled {
            if systemSleepDisabled() { return } // 别人关的，不接管
            try? FileManager.default.createDirectory(
                at: markerURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            FileManager.default.createFile(atPath: markerURL.path, contents: Data())
            if setSystemSleepDisabled(true) {
                ownsSleepDisabled = true
                log.notice("sleep disabled")
            } else {
                try? FileManager.default.removeItem(at: markerURL)
            }
        } else if !keepAwake && ownsSleepDisabled {
            setSystemSleepDisabled(false)
            try? FileManager.default.removeItem(at: markerURL)
            ownsSleepDisabled = false
            log.notice("sleep restored (\(self.state, privacy: .public))")
        }
    }

    func restoreAndExit(_ code: Int32) -> Never {
        apply(keepAwake: false)
        exit(code)
    }

    func fillStatus(_ reply: xpc_object_t) {
        xpc_dictionary_set_string(reply, "state", state)
        xpc_dictionary_set_bool(reply, "sleep_disabled", systemSleepDisabled())
        xpc_dictionary_set_bool(reply, "owns_sleep_disabled", ownsSleepDisabled)
        xpc_dictionary_set_bool(reply, "has_battery", power.hasBattery)
        xpc_dictionary_set_int64(reply, "battery", Int64(power.percent))
        xpc_dictionary_set_bool(reply, "on_ac", power.onAC)
        xpc_dictionary_set_int64(reply, "thermal", Int64(thermal))
        xpc_dictionary_set_int64(reply, "version", 1)
    }

    func handle(message: xpc_object_t, from client: Client) {
        if xpc_get_type(message) == XPC_TYPE_ERROR {
            // 对端退出 / 崩溃 / 签名不符：去掉它，必要时立刻恢复睡眠。
            clients.removeValue(forKey: ObjectIdentifier(client.connection))
            evaluate()
            return
        }
        guard xpc_get_type(message) == XPC_TYPE_DICTIONARY else { return }
        let op = xpc_dictionary_get_string(message, "op").map { String(cString: $0) } ?? "status"
        switch op {
        case "set":
            client.config.enabled = xpc_dictionary_get_bool(message, "enabled")
            client.config.batteryThreshold = Int(max(0, min(100, xpc_dictionary_get_int64(message, "battery_threshold"))))
            client.config.thermalGuard = xpc_dictionary_get_bool(message, "thermal_guard")
            client.lastSeen = Date()
        case "release":
            client.config.enabled = false
        default:
            client.lastSeen = Date()
        }
        evaluate()
        if let reply = xpc_dictionary_create_reply(message) {
            fillStatus(reply)
            xpc_connection_send_message(client.connection, reply)
        }
    }
}

// MARK: - 入口

guard let bundleId = appBundleIdentifier() else {
    log.error("not inside an .app bundle")
    exit(1)
}
let helper = Helper(label: "\(bundleId).lidhelper")
helper.recoverFromPreviousRun()

let team = ownTeamIdentifier()
if team == nil { log.error("helper is not Developer ID signed; refusing all clients") }
let requirement = team.map {
    "anchor apple generic and identifier \"\(bundleId)\" and certificate leaf[subject.OU] = \"\($0)\""
}

let listener = xpc_connection_create_mach_service(
    helper.label, DispatchQueue.main, UInt64(XPC_CONNECTION_MACH_SERVICE_LISTENER))
xpc_connection_set_event_handler(listener) { peer in
    guard xpc_get_type(peer) == XPC_TYPE_CONNECTION else { return }
    guard let requirement, xpc_connection_set_peer_code_signing_requirement(peer, requirement) == 0 else {
        xpc_connection_cancel(peer)
        return
    }
    let client = Client(connection: peer)
    helper.clients[ObjectIdentifier(peer)] = client
    xpc_connection_set_event_handler(peer) { message in helper.handle(message: message, from: client) }
    xpc_connection_resume(peer)
}
xpc_connection_resume(listener)

signal(SIGTERM, SIG_IGN)
signal(SIGINT, SIG_IGN)
var signalSources: [DispatchSourceSignal] = []
for sig in [SIGTERM, SIGINT] {
    let source = DispatchSource.makeSignalSource(signal: sig, queue: .main)
    source.setEventHandler { helper.restoreAndExit(0) }
    source.resume()
    signalSources.append(source)
}

let timer = DispatchSource.makeTimerSource(queue: .main)
timer.schedule(deadline: .now() + tickInterval, repeating: tickInterval)
timer.setEventHandler {
    helper.evaluate()
    if helper.clients.isEmpty && !helper.ownsSleepDisabled
        && Date().timeIntervalSince(helper.idleSince) >= idleExitAfter {
        exit(0)
    }
}
timer.resume()

helper.evaluate()
dispatchMain()
