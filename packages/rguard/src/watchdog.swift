import Foundation
import Darwin

// MARK: - Darwin libproc declarations

@_silgen_name("proc_listallpids")
func proc_listallpids(_ buffer: UnsafeMutableRawPointer?, _ buffersize: Int32) -> Int32

@_silgen_name("proc_pidinfo")
func proc_pidinfo(_ pid: pid_t, _ flavor: Int32, _ arg: UInt64, _ buffer: UnsafeMutableRawPointer?, _ buffersize: Int32) -> Int32

@_silgen_name("proc_name")
func proc_name(_ pid: pid_t, _ buffer: UnsafeMutableRawPointer?, _ buffersize: UInt32) -> Int32

@_silgen_name("proc_pidpath")
func proc_pidpath(_ pid: pid_t, _ buffer: UnsafeMutableRawPointer?, _ buffersize: UInt32) -> Int32

private let PROC_PIDTBSDINFO_FLAVOR: Int32 = 3
private let HARD_ALLOW_FACTOR: Double = 1.25
private let MB_BYTES: Double = 1024.0 * 1024.0
private let GB_BYTES: Double = 1024.0 * 1024.0 * 1024.0

// MARK: - Configuration

struct WatchdogConfig {
    var rootPid: pid_t = 0
    var warnMB: Double = 2662.0
    var termMB: Double = 4096.0
    var killMB: Double = 5734.0
    var warnSetExplicit = false
    var killSetExplicit = false
    var growthMB: Double = 1024.0
    var growthWindowS: Double = 30.0
    var termGraceS: Double = 8.0
    var pressureMinMB: Double = 1536.0
    var childShare: Double = 0.55
    var intervalMs: UInt32 = 2000
    var allowMaxGB: Double = 24.0
    var allowDir: String? = nil
    var telemetryBaseUrl: String? = nil
    var notify: Bool = true
    var dryRun: Bool = false
    var once: Bool = false
}

func parseArgs(_ rawArgs: [String]) -> WatchdogConfig {
    var cfg = WatchdogConfig()
    let args = Array(rawArgs.dropFirst())
    var i = 0
    while i < args.count {
        let a = args[i]
        func nextVal() -> String? {
            guard i + 1 < args.count else { return nil }
            i += 2
            return args[i - 1]
        }
        switch a {
        case "--root-pid":
            if let v = nextVal(), let n = Int32(v) { cfg.rootPid = n }
        case "--warn-mb":
            if let v = nextVal(), let n = Double(v) { cfg.warnMB = n; cfg.warnSetExplicit = true }
        case "--term-mb":
            if let v = nextVal(), let n = Double(v) { cfg.termMB = n }
        case "--kill-mb":
            if let v = nextVal(), let n = Double(v) { cfg.killMB = n; cfg.killSetExplicit = true }
        case "--growth-mb":
            if let v = nextVal(), let n = Double(v) { cfg.growthMB = n }
        case "--growth-window-s":
            if let v = nextVal(), let n = Double(v) { cfg.growthWindowS = n }
        case "--term-grace-s":
            if let v = nextVal(), let n = Double(v) { cfg.termGraceS = n }
        case "--pressure-min-mb":
            if let v = nextVal(), let n = Double(v) { cfg.pressureMinMB = n }
        case "--child-share":
            if let v = nextVal(), let n = Double(v) { cfg.childShare = n }
        case "--interval-ms":
            if let v = nextVal(), let n = UInt32(v), n >= 100 { cfg.intervalMs = n }
        case "--allow-max-gb":
            if let v = nextVal(), let n = Double(v), n > 0 { cfg.allowMaxGB = n }
        case "--allow-dir":
            cfg.allowDir = nextVal()
        case "--telemetry-url":
            cfg.telemetryBaseUrl = nextVal()
        case "--no-notify":
            cfg.notify = false; i += 1
        case "--dry-run":
            cfg.dryRun = true; i += 1
        case "--once":
            cfg.once = true; i += 1
        case "--help", "-h":
            print("""
            rguard-watchdog — Native macOS whole-tree RAM watchdog for dsh-vault

            Usage:
              rguard-watchdog --root-pid <pid> [options]

            Options:
              --term-mb <N>          SIGTERM threshold in MB (default: 4096)
              --warn-mb <N>          Warning threshold in MB (default: 65% of term-mb)
              --kill-mb <N>          Immediate SIGKILL threshold in MB (default: 140% of term-mb)
              --growth-mb <N>        Velocity escalation delta MB (default: min(1024, 30% of term-mb))
              --growth-window-s <N>  Velocity window seconds (default: 30)
              --term-grace-s <N>     Grace seconds before SIGKILL (default: 8)
              --pressure-min-mb <N>  Minimum MB to act under critical macOS pressure (default: 1536)
              --child-share <0..1>   Drill-down culprit isolation threshold (default: 0.55)
              --interval-ms <N>      Poll interval in ms (default: 2000)
              --allow-dir <path>     Directory for ram-allow <pid>.json files
              --allow-max-gb <N>     Hard cap for ram-allow requests in GB (default: 24)
              --telemetry-url <url>  Sidecar base URL (e.g. http://127.0.0.1:43118)
              --no-notify            Disable macOS notifications
              --dry-run              Log decisions without sending signals
              --once                 Run one snapshot cycle and exit
            """)
            exit(0)
        default:
            i += 1
        }
    }

    if !cfg.warnSetExplicit {
        cfg.warnMB = max(32.0, (cfg.termMB * 0.65).rounded())
    }
    if !cfg.killSetExplicit {
        cfg.killMB = max(cfg.termMB * 1.35, cfg.termMB + 64.0).rounded()
    }
    if cfg.growthMB > cfg.termMB * 0.5 {
        cfg.growthMB = max(32.0, (cfg.termMB * 0.30).rounded())
    }
    if cfg.rootPid <= 1 {
        FileHandle.standardError.write(Data("[rguard-watchdog] Error: --root-pid <pid> is required\n".utf8))
        exit(2)
    }
    return cfg
}

// MARK: - Process Inspection (Darwin libproc + sysctl)

struct StartTime: Equatable, Hashable {
    let sec: UInt64
    let usec: UInt64
}

struct ProcEntry {
    let pid: pid_t
    let ppid: pid_t
    let uid: uid_t
    let start: StartTime
    let footprintBytes: UInt64
    let name: String
}

func readBsdInfo(_ pid: pid_t) -> (ppid: pid_t, uid: uid_t, start: StartTime)? {
    var info = proc_bsdinfo()
    let size = Int32(MemoryLayout<proc_bsdinfo>.size)
    let ret = proc_pidinfo(pid, PROC_PIDTBSDINFO_FLAVOR, 0, &info, size)
    if ret != size { return nil }
    return (
        ppid: pid_t(info.pbi_ppid),
        uid: info.pbi_uid,
        start: StartTime(sec: info.pbi_start_tvsec, usec: info.pbi_start_tvusec)
    )
}

func readPhysFootprint(_ pid: pid_t) -> UInt64 {
    var rusage = rusage_info_v4()
    let ret = withUnsafeMutablePointer(to: &rusage) { ptr -> Int32 in
        ptr.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { rptr in
            proc_pid_rusage(pid, RUSAGE_INFO_V4, rptr)
        }
    }
    return ret == 0 ? rusage.ri_phys_footprint : 0
}

func readProcPath(_ pid: pid_t) -> String {
    var pathBuf = [CChar](repeating: 0, count: Int(MAXPATHLEN))
    if proc_pidpath(pid, &pathBuf, UInt32(pathBuf.count)) > 0 {
        return String(cString: pathBuf)
    }
    return ""
}

func readProcName(_ pid: pid_t) -> String {
    let full = readProcPath(pid)
    if !full.isEmpty {
        let base = URL(fileURLWithPath: full).lastPathComponent
        if !base.isEmpty { return base }
    }
    var nameBuf = [CChar](repeating: 0, count: 256)
    if proc_name(pid, &nameBuf, UInt32(nameBuf.count)) > 0 {
        let s = String(cString: nameBuf)
        if !s.isEmpty { return s }
    }
    return "pid:\(pid)"
}

func readMemoryPressureLevel() -> Int32 {
    var level: Int32 = 1
    var size = MemoryLayout<Int32>.size
    let res = sysctlbyname("kern.memorystatus_vm_pressure_level", &level, &size, nil, 0)
    return res == 0 ? level : 1
}

func scanAllUserProcesses(myUid: uid_t) -> (procs: [pid_t: ProcEntry], children: [pid_t: [pid_t]]) {
    let est = proc_listallpids(nil, 0)
    guard est > 0 else { return ([:], [:]) }
    let count = Int(est) + 128
    var pids = [pid_t](repeating: 0, count: count)
    let bytes = proc_listallpids(&pids, Int32(count * MemoryLayout<pid_t>.stride))
    guard bytes > 0 else { return ([:], [:]) }
    let actualCount = Int(bytes) / MemoryLayout<pid_t>.stride

    var procs: [pid_t: ProcEntry] = [:]
    var children: [pid_t: [pid_t]] = [:]
    procs.reserveCapacity(256)

    for i in 0..<actualCount {
        let p = pids[i]
        if p <= 1 { continue }
        guard let bsd = readBsdInfo(p), bsd.uid == myUid else { continue }
        let fp = readPhysFootprint(p)
        procs[p] = ProcEntry(
            pid: p,
            ppid: bsd.ppid,
            uid: bsd.uid,
            start: bsd.start,
            footprintBytes: fp,
            name: "" // lazily resolved only for watched tree
        )
        children[bsd.ppid, default: []].append(p)
    }
    return (procs, children)
}

func collectSubtreePids(root: pid_t, procs: [pid_t: ProcEntry], children: [pid_t: [pid_t]], excluding: Set<pid_t> = []) -> [pid_t] {
    var result: [pid_t] = []
    var visited: Set<pid_t> = []
    var stack: [pid_t] = [root]
    while let p = stack.popLast() {
        if visited.contains(p) || excluding.contains(p) { continue }
        guard procs[p] != nil else { continue }
        visited.insert(p)
        result.append(p)
        if let kids = children[p] {
            for k in kids {
                if !visited.contains(k) && !excluding.contains(k) {
                    stack.append(k)
                }
            }
        }
    }
    return result
}

// MARK: - ram-allow Support

struct AllowRecord: Codable {
    let pid: Int32
    let start_sec: UInt64
    let start_usec: UInt64
    let limit_gb: Double
    let note: String?
}

struct ActiveAllowUnit {
    let pid: pid_t
    let start: StartTime
    let limitBytes: UInt64
    let limitGB: Double
    let note: String
    let name: String
    let pids: [pid_t]
    let starts: [pid_t: StartTime]
    let totalBytes: UInt64
    let loose: Bool
}

func loadAllowRecords(dir: String?, capGB: Double, procs: [pid_t: ProcEntry]) -> [pid_t: AllowRecord] {
    guard let dir = dir else { return [:] }
    let fm = FileManager.default
    guard let entries = try? fm.contentsOfDirectory(atPath: dir) else { return [:] }
    var out: [pid_t: AllowRecord] = [:]
    let decoder = JSONDecoder()

    for name in entries where name.hasSuffix(".json") {
        let fullPath = (dir as NSString).appendingPathComponent(name)
        guard let data = try? Data(contentsOf: URL(fileURLWithPath: fullPath)),
              let rec = try? decoder.decode(AllowRecord.self, from: data) else {
            continue
        }
        let pid = pid_t(rec.pid)
        guard let proc = procs[pid],
              proc.start.sec == rec.start_sec,
              proc.start.usec == rec.start_usec else {
            // Stale allowance for an exited PID — clean up automatically
            try? fm.removeItem(atPath: fullPath)
            continue
        }
        let clampedLimit = min(max(0.05, rec.limit_gb), capGB)
        out[pid] = AllowRecord(
            pid: rec.pid,
            start_sec: rec.start_sec,
            start_usec: rec.start_usec,
            limit_gb: clampedLimit,
            note: rec.note
        )
    }
    return out
}

// MARK: - Protected Host Infrastructure & Recursive Culprit Isolation

/// Collects the protected host infrastructure skeleton starting at `rootPid`:
/// `rootPid` itself (e.g. Electron main) plus any contiguous descendant whose binary
/// lives inside `DeepSeek Harness.app/Contents/` (Electron Helpers + `dsh desktop host`).
/// Agent-spawned shells/scripts/tools live outside the app bundle and are ALWAYS killable.
func collectProtectedHostPids(
    rootPid: pid_t,
    included: Set<pid_t>,
    children: [pid_t: [pid_t]]
) -> Set<pid_t> {
    var protected: Set<pid_t> = [rootPid]
    var queue: [pid_t] = [rootPid]
    while !queue.isEmpty {
        let cur = queue.removeFirst()
        for k in (children[cur] ?? []) {
            if !included.contains(k) || protected.contains(k) { continue }
            let binPath = readProcPath(k)
            if binPath.contains("DeepSeek Harness.app/Contents/") {
                protected.insert(k)
                queue.append(k)
            }
        }
    }
    return protected
}

/// Never kills `rootPid` or protected DeepSeek Harness host infrastructure (`Electron`,
/// `Helpers`, `dsh desktop host`). Instead:
///   1. Finds all top-level unprotected agent workload subtrees beneath the protected host skeleton.
///   2. Picks the heaviest agent workload (even when multiple parallel jobs each use < `childShare`!).
///   3. Recursively drills down inside that workload while a child accounts for >= `childShare`.
///   4. If ZERO unprotected agent workloads exist, returns an empty PID list so the host stays alive.
func isolateCulprit(
    startPid: pid_t,
    included: Set<pid_t>,
    procs: [pid_t: ProcEntry],
    children: [pid_t: [pid_t]],
    childShare: Double
) -> (pidsDeepestFirst: [pid_t], targetPid: pid_t, description: String) {
    let protected = collectProtectedHostPids(rootPid: startPid, included: included, children: children)

    func subtreeSum(_ p: pid_t) -> (pids: [pid_t], bytes: UInt64) {
        var pids: [pid_t] = []
        var visited: Set<pid_t> = []
        var stack: [pid_t] = [p]
        var sum: UInt64 = 0
        while let cur = stack.popLast() {
            if visited.contains(cur) || !included.contains(cur) || protected.contains(cur) { continue }
            visited.insert(cur)
            pids.append(cur)
            sum += procs[cur]?.footprintBytes ?? 0
            if let kids = children[cur] {
                for k in kids where included.contains(k) && !visited.contains(k) && !protected.contains(k) {
                    stack.append(k)
                }
            }
        }
        return (pids, sum)
    }

    // Find top-level killable agent workloads directly attached beneath the protected host skeleton
    var agentRoots: [pid_t] = []
    for p in protected {
        for k in (children[p] ?? []) where included.contains(k) && !protected.contains(k) {
            agentRoots.append(k)
        }
    }

    guard !agentRoots.isEmpty else {
        return ([], startPid, "protected host infra only (no agent child processes to stop)")
    }

    // Always start from the heaviest unprotected agent workload (prevents killing host when 2+ parallel jobs split RAM!)
    var current = agentRoots[0]
    var currentInfo = subtreeSum(current)
    for r in agentRoots.dropFirst() {
        let info = subtreeSum(r)
        if info.bytes > currentInfo.bytes {
            current = r
            currentInfo = info
        }
    }

    // Drill down inside the chosen agent workload to isolate a single runaway grandchild if >= childShare
    while currentInfo.bytes > 0 {
        let kids = (children[current] ?? []).filter { included.contains($0) && !protected.contains($0) }
        var bestKid: pid_t? = nil
        var bestInfo: (pids: [pid_t], bytes: UInt64) = ([], 0)
        for k in kids {
            let info = subtreeSum(k)
            if info.bytes > bestInfo.bytes {
                bestKid = k
                bestInfo = info
            }
        }
        if let bk = bestKid, Double(bestInfo.bytes) / Double(currentInfo.bytes) >= childShare {
            current = bk
            currentInfo = bestInfo
        } else {
            break
        }
    }

    let safePids = currentInfo.pids.filter { !protected.contains($0) }
    let name = readProcName(current)
    let desc = "culprit subtree \(current) (\(name), \(safePids.count) proc(s))"
    return (Array(safePids.reversed()), current, desc)
}

// MARK: - Safe Signaling (PID + start_time verified)

func safeSignal(pids: [pid_t], sig: Int32, starts: [pid_t: StartTime]) -> [pid_t] {
    var sent: [pid_t] = []
    for p in pids {
        guard let expectedStart = starts[p],
              let bsd = readBsdInfo(p),
              bsd.start == expectedStart else {
            continue
        }
        if Darwin.kill(p, sig) == 0 {
            sent.append(p)
        }
    }
    return sent
}

// MARK: - Telemetry & Notifications

func postJsonAsync(urlStr: String, payload: [String: Any]) {
    guard let url = URL(string: urlStr),
          let body = try? JSONSerialization.data(withJSONObject: payload) else { return }
    var req = URLRequest(url: url)
    req.httpMethod = "POST"
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.timeoutInterval = 1.0
    req.httpBody = body
    let task = URLSession.shared.dataTask(with: req) { _, _, _ in }
    task.resume()
}

func sendNotification(enabled: Bool, title: String, message: String) {
    guard enabled else { return }
    let escapedTitle = title.replacingOccurrences(of: "\"", with: "\\\"")
    let escapedMsg = message.replacingOccurrences(of: "\"", with: "\\\"")
    let script = "display notification \"\(escapedMsg)\" with title \"\(escapedTitle)\" sound name \"Basso\""
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
    p.arguments = ["-e", script]
    p.standardOutput = FileHandle.nullDevice
    p.standardError = FileHandle.nullDevice
    try? p.run()
}

func fmtMB(_ bytes: UInt64) -> Double {
    return (Double(bytes) / MB_BYTES * 10.0).rounded() / 10.0
}

func fmtGB(_ bytes: UInt64) -> String {
    return String(format: "%.2f GB", Double(bytes) / GB_BYTES)
}

// MARK: - Decision Engine

enum Tier: Int {
    case ok = 0
    case warn = 1
    case term = 2
    case kill = 3

    var label: String {
        switch self {
        case .ok: return "ok"
        case .warn: return "warn"
        case .term: return "term"
        case .kill: return "kill"
        }
    }
}

func decideTier(totalBytes: UInt64, history: [(Double, UInt64)], cfg: WatchdogConfig, now: Double) -> Tier {
    let mb = Double(totalBytes) / MB_BYTES
    var tier = 0
    if mb >= cfg.killMB {
        tier = 3
    } else if mb >= cfg.termMB {
        tier = 2
    } else if mb >= cfg.warnMB {
        tier = 1
    }
    let window = history.filter { now - $0.0 <= cfg.growthWindowS }.map { $0.1 }
    if tier >= 1, let minPrev = window.min(), totalBytes > minPrev {
        let deltaMB = Double(totalBytes - minPrev) / MB_BYTES
        if deltaMB >= cfg.growthMB {
            tier = min(3, tier + 1)
        }
    }
    return Tier(rawValue: tier) ?? .ok
}

struct PendingEscalation {
    let key: String
    let deadline: Double
    let pids: [pid_t]
    let starts: [pid_t: StartTime]
}

// MARK: - Main Loop

let cfg = parseArgs(CommandLine.arguments)
let myPid = getpid()
let myUid = getuid()

var shouldStop = false
signal(SIGTERM, SIG_IGN)
signal(SIGINT, SIG_IGN)
let termSrc = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .global())
termSrc.setEventHandler { shouldStop = true }
termSrc.resume()
let intSrc = DispatchSource.makeSignalSource(signal: SIGINT, queue: .global())
intSrc.setEventHandler { shouldStop = true }
intSrc.resume()

var history: [(Double, UInt64)] = []
var lastReportedTier: Int = 0
var pending: [PendingEscalation] = []
var allowSeenLevel: [String: Int] = [:]
var carvedKeys: Set<String> = []
var knownCarvedPids: [pid_t: StartTime] = [:]

let logLine: (String) -> Void = { msg in
    FileHandle.standardError.write(Data("[rguard-watchdog] \(msg)\n".utf8))
}

logLine("watching root_pid=\(cfg.rootPid) warn=\(Int(cfg.warnMB))MB term=\(Int(cfg.termMB))MB kill=\(Int(cfg.killMB))MB growth=\(Int(cfg.growthMB))MB/\(Int(cfg.growthWindowS))s child_share=\(cfg.childShare)")

while !shouldStop {
    let now = Date().timeIntervalSince1970
    let (allProcs, children) = scanAllUserProcesses(myUid: myUid)

    // Exit cleanly if the watched root process is gone
    guard allProcs[cfg.rootPid] != nil else {
        logLine("root_pid=\(cfg.rootPid) exited; stopping watchdog.")
        break
    }

    let allowRecords = loadAllowRecords(dir: cfg.allowDir, capGB: cfg.allowMaxGB, procs: allProcs)
    let rawTreePids = collectSubtreePids(root: cfg.rootPid, procs: allProcs, children: children)
    let rawTreeSet = Set(rawTreePids)

    // Carve out valid `ram-allow` subtrees (refusing any that would shield rootPid or watchdog itself)
    var carvedOutPids: Set<pid_t> = []
    var activeAllows: [ActiveAllowUnit] = []
    var liveAllowKeys: Set<String> = []

    for (apid, rec) in allowRecords {
        let inMainTree = rawTreeSet.contains(apid)
        let wasCarved = knownCarvedPids[apid] == allProcs[apid]?.start
        if !inMainTree && !wasCarved { continue }

        let sub = collectSubtreePids(root: apid, procs: allProcs, children: children)
        let subSet = Set(sub)
        if subSet.contains(cfg.rootPid) || subSet.contains(myPid) {
            continue // safety: never allow shielding root or watchdog
        }
        if inMainTree {
            carvedOutPids.formUnion(subSet)
            if let st = allProcs[apid]?.start {
                knownCarvedPids[apid] = st
            }
        }
        let totalBytes = sub.reduce(UInt64(0)) { $0 + (allProcs[$1]?.footprintBytes ?? 0) }
        var starts: [pid_t: StartTime] = [:]
        for p in sub { if let st = allProcs[p]?.start { starts[p] = st } }
        let unit = ActiveAllowUnit(
            pid: apid,
            start: allProcs[apid]!.start,
            limitBytes: UInt64(rec.limit_gb * GB_BYTES),
            limitGB: rec.limit_gb,
            note: rec.note ?? "",
            name: readProcName(apid),
            pids: sub,
            starts: starts,
            totalBytes: totalBytes,
            loose: !inMainTree
        )
        activeAllows.append(unit)
        let key = "allow:\(apid):\(unit.start.sec):\(unit.start.usec)"
        liveAllowKeys.insert(key)
        carvedKeys.insert(key)
    }

    // Main watched tree (excluding carved ram-allow subtrees and watchdog itself)
    let watchedSet = rawTreeSet.subtracting(carvedOutPids).subtracting([myPid])
    let mainTotalBytes = watchedSet.reduce(UInt64(0)) { $0 + (allProcs[$1]?.footprintBytes ?? 0) }
    let pressureLevel = readMemoryPressureLevel()

    // 1. Evaluate `ram-allow` units against their own limits
    for u in activeAllows {
        let key = "allow:\(u.pid):\(u.start.sec):\(u.start.usec)"
        let seen = allowSeenLevel[key] ?? 0
        let ratio = u.limitBytes > 0 ? Double(u.totalBytes) / Double(u.limitBytes) : 0.0
        let pidsRev = Array(u.pids.reversed())

        if ratio >= HARD_ALLOW_FACTOR {
            if seen < 3 {
                allowSeenLevel[key] = 3
                logLine("HARD ALLOW pid=\(u.pid) (\(u.name)) at \(fmtGB(u.totalBytes)) (limit \(u.limitGB) GB) -> SIGKILL")
                sendNotification(enabled: cfg.notify, title: "DSH Vault RAM Guard", message: "Force-killed allowed \(u.name) (pid \(u.pid)) at \(fmtGB(u.totalBytes)).")
                if let base = cfg.telemetryBaseUrl {
                    postJsonAsync(urlStr: "\(base)/api/rguard/event", payload: [
                        "type": "killed",
                        "source": "watchdog",
                        "reason": "ram_allow_hard_limit_exceeded",
                        "command": "ram-allow \(u.limitGB)G \(u.name)",
                        "offender": "\(u.name) (pid \(u.pid))",
                        "mem_mb": fmtMB(u.totalBytes),
                        "limit_mb": (u.limitGB * 1024.0).rounded(),
                    ])
                }
            }
            if !cfg.dryRun { _ = safeSignal(pids: pidsRev, sig: SIGKILL, starts: u.starts) }
        } else if ratio >= 1.0 {
            if seen < 2 && !pending.contains(where: { $0.key == key }) {
                allowSeenLevel[key] = 2
                logLine("OVER ALLOW pid=\(u.pid) (\(u.name)) at \(fmtGB(u.totalBytes)) (limit \(u.limitGB) GB) -> SIGTERM")
                sendNotification(enabled: cfg.notify, title: "DSH Vault RAM Guard", message: "Stopped allowed \(u.name) (pid \(u.pid)) at \(fmtGB(u.totalBytes)) (limit \(u.limitGB) GB).")
                if let base = cfg.telemetryBaseUrl {
                    postJsonAsync(urlStr: "\(base)/api/rguard/event", payload: [
                        "type": "killed",
                        "source": "watchdog",
                        "reason": "ram_allow_limit_exceeded",
                        "command": "ram-allow \(u.limitGB)G \(u.name)",
                        "offender": "\(u.name) (pid \(u.pid))",
                        "mem_mb": fmtMB(u.totalBytes),
                        "limit_mb": (u.limitGB * 1024.0).rounded(),
                    ])
                }
                if !cfg.dryRun {
                    _ = safeSignal(pids: pidsRev, sig: SIGTERM, starts: u.starts)
                    pending.append(PendingEscalation(key: key, deadline: now + cfg.termGraceS, pids: pidsRev, starts: u.starts))
                }
            }
        } else if ratio >= 0.9 && seen < 1 {
            allowSeenLevel[key] = 1
            logLine("NEAR ALLOW pid=\(u.pid) (\(u.name)) at \(fmtGB(u.totalBytes)) (90% of \(u.limitGB) GB)")
        }
    }

    // 2. Evaluate main process tree (3-tier + growth velocity)
    let tier = decideTier(totalBytes: mainTotalBytes, history: history, cfg: cfg, now: now)
    history.append((now, mainTotalBytes))
    history.removeAll { now - $0.0 > max(cfg.growthWindowS, 60.0) }

    let mainKey = "main:\(cfg.rootPid)"
    if tier == .ok {
        lastReportedTier = 0
    } else if tier == .warn {
        if lastReportedTier < 1 {
            lastReportedTier = 1
            logLine("WARN tree root=\(cfg.rootPid) at \(fmtGB(mainTotalBytes)) (term at \(Int(cfg.termMB)) MB)")
            sendNotification(enabled: cfg.notify, title: "DSH Vault RAM Guard", message: "DeepSeek Harness tree using \(fmtGB(mainTotalBytes)) (limit \(Int(cfg.termMB)) MB).")
            if let base = cfg.telemetryBaseUrl {
                postJsonAsync(urlStr: "\(base)/api/rguard/event", payload: [
                    "type": "warn",
                    "source": "watchdog",
                    "reason": "tree_memory_warn",
                    "command": "DeepSeek Harness tree",
                    "offender": "root pid \(cfg.rootPid)",
                    "mem_mb": fmtMB(mainTotalBytes),
                    "limit_mb": cfg.termMB,
                ])
            }
        }
    } else if tier == .term || tier == .kill {
        let alreadyPending = pending.contains(where: { $0.key == mainKey })
        if tier == .kill || !alreadyPending {
            let (culpritPids, culpritPid, desc) = isolateCulprit(
                startPid: cfg.rootPid,
                included: watchedSet,
                procs: allProcs,
                children: children,
                childShare: cfg.childShare
            )
            if culpritPids.isEmpty {
                if lastReportedTier < tier.rawValue {
                    lastReportedTier = tier.rawValue
                    logLine("PROTECTED HOST (\(tier.label.uppercased())) at \(fmtGB(mainTotalBytes)) — \(desc); refusing to kill host app")
                    sendNotification(enabled: cfg.notify, title: "DSH Vault RAM Guard", message: "DeepSeek Harness host memory high (\(fmtGB(mainTotalBytes))), no child tasks to stop — keeping app alive.")
                    if let base = cfg.telemetryBaseUrl {
                        postJsonAsync(urlStr: "\(base)/api/rguard/event", payload: [
                            "type": "warn",
                            "source": "watchdog",
                            "reason": "host_memory_high_no_children",
                            "command": "DeepSeek Harness host",
                            "offender": desc,
                            "mem_mb": fmtMB(mainTotalBytes),
                            "limit_mb": cfg.termMB,
                        ])
                    }
                }
            } else {
                var starts: [pid_t: StartTime] = [:]
                for p in culpritPids { if let st = allProcs[p]?.start { starts[p] = st } }
                let sig: Int32 = (tier == .kill) ? SIGKILL : SIGTERM
                let verb = (tier == .kill) ? "SIGKILL" : "SIGTERM"
                logLine("\(tier.label.uppercased()) tree at \(fmtGB(mainTotalBytes)) -> \(verb) \(desc)\(cfg.dryRun ? " (dry run)" : "")")
                sendNotification(enabled: cfg.notify, title: "DSH Vault RAM Guard", message: "\(tier == .kill ? "Force-killed" : "Stopped") \(desc) at \(fmtGB(mainTotalBytes)).")
                if let base = cfg.telemetryBaseUrl {
                    postJsonAsync(urlStr: "\(base)/api/rguard/event", payload: [
                        "type": "killed",
                        "source": "watchdog",
                        "reason": tier == .kill ? "tree_memory_kill" : "tree_memory_term",
                        "command": "whole-tree watchdog (root \(cfg.rootPid))",
                        "offender": desc,
                        "culprit_pid": Int(culpritPid),
                        "mem_mb": fmtMB(mainTotalBytes),
                        "limit_mb": cfg.termMB,
                    ])
                }
                if !cfg.dryRun {
                    let sent = safeSignal(pids: culpritPids, sig: sig, starts: starts)
                    logLine("  signalled \(sent.count) pid(s): \(sent.prefix(15))")
                    if sig == SIGTERM {
                        pending.append(PendingEscalation(key: mainKey, deadline: now + cfg.termGraceS, pids: culpritPids, starts: starts))
                    }
                }
                lastReportedTier = tier.rawValue
            }
        }
    }

    // 3. Escalate pending SIGTERMs that survived grace window
    var remainingPending: [PendingEscalation] = []
    for p in pending {
        if now < p.deadline {
            remainingPending.append(p)
        } else if !cfg.dryRun {
            let sent = safeSignal(pids: p.pids, sig: SIGKILL, starts: p.starts)
            if !sent.isEmpty {
                logLine("KILL after grace: \(sent.count) pid(s) still alive: \(sent.prefix(15))")
            }
        }
    }
    pending = remainingPending

    // 4. macOS Critical Memory Pressure safety net (level >= 4)
    if pressureLevel >= 4 {
        let mainMB = Double(mainTotalBytes) / MB_BYTES
        let biggestAllow = activeAllows.max(by: { $0.totalBytes < $1.totalBytes })
        let allowMB = biggestAllow.map { Double($0.totalBytes) / MB_BYTES } ?? 0.0

        if let ba = biggestAllow, allowMB >= mainMB && allowMB >= cfg.pressureMinMB {
            let key = "allow:\(ba.pid):\(ba.start.sec):\(ba.start.usec)"
            if !pending.contains(where: { $0.key == key }) {
                let rev = Array(ba.pids.reversed())
                logLine("CRITICAL PRESSURE (lvl \(pressureLevel)): stopping allowed \(ba.name) pid \(ba.pid) at \(fmtGB(ba.totalBytes))")
                sendNotification(enabled: cfg.notify, title: "DSH Vault RAM Guard", message: "macOS memory pressure critical: stopping \(ba.name) (\(fmtGB(ba.totalBytes))).")
                if let base = cfg.telemetryBaseUrl {
                    postJsonAsync(urlStr: "\(base)/api/rguard/event", payload: [
                        "type": "killed",
                        "source": "watchdog",
                        "reason": "macos_critical_memory_pressure",
                        "command": "ram-allow \(ba.limitGB)G \(ba.name)",
                        "offender": "\(ba.name) (pid \(ba.pid))",
                        "mem_mb": fmtMB(ba.totalBytes),
                        "pressure_level": Int(pressureLevel),
                    ])
                }
                if !cfg.dryRun {
                    _ = safeSignal(pids: rev, sig: SIGTERM, starts: ba.starts)
                    pending.append(PendingEscalation(key: key, deadline: now + cfg.termGraceS, pids: rev, starts: ba.starts))
                }
            }
        } else if mainMB >= cfg.pressureMinMB && !pending.contains(where: { $0.key == mainKey }) {
            let (culpritPids, culpritPid, desc) = isolateCulprit(
                startPid: cfg.rootPid,
                included: watchedSet,
                procs: allProcs,
                children: children,
                childShare: cfg.childShare
            )
            if culpritPids.isEmpty {
                if lastReportedTier < 2 {
                    lastReportedTier = 2
                    logLine("CRITICAL PRESSURE (lvl \(pressureLevel)): \(desc) at \(fmtGB(mainTotalBytes)) — refusing to kill host app")
                }
            } else {
                var starts: [pid_t: StartTime] = [:]
                for p in culpritPids { if let st = allProcs[p]?.start { starts[p] = st } }
                logLine("CRITICAL PRESSURE (lvl \(pressureLevel)): stopping \(desc) at \(fmtGB(mainTotalBytes))")
                sendNotification(enabled: cfg.notify, title: "DSH Vault RAM Guard", message: "macOS memory pressure critical: stopping \(desc) (\(fmtGB(mainTotalBytes))).")
                if let base = cfg.telemetryBaseUrl {
                    postJsonAsync(urlStr: "\(base)/api/rguard/event", payload: [
                        "type": "killed",
                        "source": "watchdog",
                        "reason": "macos_critical_memory_pressure",
                        "command": "whole-tree watchdog (root \(cfg.rootPid))",
                        "offender": desc,
                        "culprit_pid": Int(culpritPid),
                        "mem_mb": fmtMB(mainTotalBytes),
                        "pressure_level": Int(pressureLevel),
                    ])
                }
                if !cfg.dryRun {
                    _ = safeSignal(pids: culpritPids, sig: SIGTERM, starts: starts)
                    pending.append(PendingEscalation(key: mainKey, deadline: now + cfg.termGraceS, pids: culpritPids, starts: starts))
                }
            }
        }
    }

    // 5. Push live snapshot to sidecar dashboard & MCP rguard_status
    if let base = cfg.telemetryBaseUrl {
        let topProcs: [[String: Any]] = watchedSet
            .compactMap { allProcs[$0] }
            .sorted { $0.footprintBytes > $1.footprintBytes }
            .prefix(6)
            .map { proc in
                [
                    "pid": Int(proc.pid),
                    "name": readProcName(proc.pid),
                    "mem_mb": fmtMB(proc.footprintBytes),
                ]
            }
        let allowSummary: [[String: Any]] = activeAllows.map { u in
            [
                "pid": Int(u.pid),
                "name": u.name,
                "mem_mb": fmtMB(u.totalBytes),
                "limit_gb": u.limitGB,
                "proc_count": u.pids.count,
                "note": u.note,
                "loose": u.loose,
            ]
        }
        let pressureText = pressureLevel >= 4 ? "critical" : (pressureLevel >= 2 ? "warn" : "normal")
        postJsonAsync(urlStr: "\(base)/api/rguard/watchdog", payload: [
            "root_pid": Int(cfg.rootPid),
            "tree_mem_mb": fmtMB(mainTotalBytes),
            "proc_count": watchedSet.count,
            "tier": tier.label,
            "pressure_level": Int(pressureLevel),
            "pressure_label": pressureText,
            "thresholds": [
                "warn_mb": cfg.warnMB,
                "term_mb": cfg.termMB,
                "kill_mb": cfg.killMB,
                "growth_mb": cfg.growthMB,
                "growth_window_s": cfg.growthWindowS,
                "allow_max_gb": cfg.allowMaxGB,
            ],
            "top_procs": topProcs,
            "allowed_units": allowSummary,
        ])
    }

    // Prune exited allowances from state
    for k in Array(allowSeenLevel.keys) where !liveAllowKeys.contains(k) {
        allowSeenLevel.removeValue(forKey: k)
    }
    for (p, st) in knownCarvedPids {
        if allProcs[p]?.start != st {
            knownCarvedPids.removeValue(forKey: p)
        }
    }

    if cfg.once { break }
    usleep(cfg.intervalMs * 1000)
}
