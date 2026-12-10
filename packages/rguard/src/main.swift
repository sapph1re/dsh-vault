import Foundation
import Darwin

// MARK: - Darwin libproc declarations

@_silgen_name("proc_listchildpids")
func proc_listchildpids(_ ppid: pid_t, _ buffer: UnsafeMutableRawPointer?, _ buffersize: Int32) -> Int32

@_silgen_name("proc_name")
func proc_name(_ pid: pid_t, _ buffer: UnsafeMutableRawPointer?, _ buffersize: UInt32) -> Int32

@_silgen_name("proc_pidinfo")
func proc_pidinfo(_ pid: pid_t, _ flavor: Int32, _ arg: UInt64, _ buffer: UnsafeMutableRawPointer?, _ buffersize: Int32) -> Int32

private let PROC_PIDTBSDINFO_FLAVOR: Int32 = 3

// MARK: - Configuration

struct GuardConfig {
    var maxMemMB: Double = 4096.0
    var maxDiskWriteMB: Double = 2048.0
    var maxCpuSec: Double? = nil
    var timeoutSec: Double? = nil
    var pollMs: UInt32 = 200
    var graceMs: UInt32 = 1500
    var telemetryUrl: String? = nil
    var command: [String] = []
}

func envDouble(_ key: String) -> Double? {
    guard let s = ProcessInfo.processInfo.environment[key], !s.isEmpty else { return nil }
    return Double(s)
}

func execPassThrough(realShell: String, args: [String]) -> Never {
    let argv = [realShell] + args
    let cArgs: [UnsafeMutablePointer<CChar>?] = argv.map { strdup($0) } + [nil]
    execv(realShell, cArgs)
    let errStr = String(cString: strerror(errno))
    FileHandle.standardError.write(Data("[rguard] execv('\(realShell)') failed: \(errStr)\n".utf8))
    exit(127)
}

func hasNonInteractiveCommandFlag(_ args: [String]) -> Bool {
    for a in args {
        if a == "--" { return false }
        if a == "-c" || (a.hasPrefix("-") && !a.hasPrefix("--") && a.contains("c")) {
            return true
        }
    }
    return false
}

func parseArgs(_ rawArgs: [String]) -> GuardConfig {
    var cfg = GuardConfig()
    if let v = envDouble("RGUARD_MAX_MEM_MB") { cfg.maxMemMB = v }
    if let v = envDouble("RGUARD_MAX_DISK_WRITE_MB") { cfg.maxDiskWriteMB = v }
    if let v = envDouble("RGUARD_MAX_CPU_SEC") { cfg.maxCpuSec = v }
    if let v = envDouble("RGUARD_TIMEOUT_SEC") { cfg.timeoutSec = v }
    if let v = envDouble("RGUARD_POLL_MS"), v >= 50 { cfg.pollMs = UInt32(v) }
    cfg.telemetryUrl = ProcessInfo.processInfo.environment["RGUARD_TELEMETRY_URL"]

    let invokedName = URL(fileURLWithPath: rawArgs.first ?? "rguard").lastPathComponent
    let args = Array(rawArgs.dropFirst())

    // Transparent bash/shell shim mode (e.g. bin/shims/bash -> ../rguard)
    let isShellShim = (invokedName == "bash" || invokedName == "zsh" || invokedName == "sh")
    if isShellShim {
        let realShell = (invokedName == "bash") ? "/bin/bash"
            : (invokedName == "sh") ? "/bin/sh"
            : (ProcessInfo.processInfo.environment["RGUARD_REAL_SHELL"] ?? "/bin/zsh")
        let alreadyGuarded = ProcessInfo.processInfo.environment["RGUARD_ACTIVE"] == "1"
        // Pass through interactive shells or nested subshells transparently with zero overhead
        if alreadyGuarded || !hasNonInteractiveCommandFlag(args) {
            execPassThrough(realShell: realShell, args: args)
        }
        cfg.command = [realShell] + args
        return cfg
    }

    if args.isEmpty {
        printUsageAndExit(1)
    }

    // Legacy SHELL=rguard wrapper mode: invoked as `rguard -c "cmd"` or `rguard -lc "cmd"`
    if let first = args.first, first.hasPrefix("-") && !first.hasPrefix("--") && first != "-h" {
        let realShell = ProcessInfo.processInfo.environment["RGUARD_REAL_SHELL"] ?? "/bin/zsh"
        let alreadyGuarded = ProcessInfo.processInfo.environment["RGUARD_ACTIVE"] == "1"
        if alreadyGuarded || !hasNonInteractiveCommandFlag(args) {
            execPassThrough(realShell: realShell, args: args)
        }
        cfg.command = [realShell] + args
        return cfg
    }

    var i = 0
    while i < args.count {
        let arg = args[i]
        if arg == "--" {
            cfg.command = Array(args[(i + 1)...])
            break
        } else if arg == "--help" || arg == "-h" {
            printUsageAndExit(0)
        } else if arg == "--max-mem-mb", i + 1 < args.count, let v = Double(args[i + 1]) {
            cfg.maxMemMB = v; i += 2
        } else if arg == "--max-disk-write-mb", i + 1 < args.count, let v = Double(args[i + 1]) {
            cfg.maxDiskWriteMB = v; i += 2
        } else if arg == "--max-cpu-sec", i + 1 < args.count, let v = Double(args[i + 1]) {
            cfg.maxCpuSec = v; i += 2
        } else if arg == "--timeout-sec", i + 1 < args.count, let v = Double(args[i + 1]) {
            cfg.timeoutSec = v; i += 2
        } else if arg == "--poll-ms", i + 1 < args.count, let v = UInt32(args[i + 1]), v >= 50 {
            cfg.pollMs = v; i += 2
        } else if arg == "--telemetry-url", i + 1 < args.count {
            cfg.telemetryUrl = args[i + 1]; i += 2
        } else {
            cfg.command = Array(args[i...])
            break
        }
    }

    if cfg.command.isEmpty {
        printUsageAndExit(1)
    }
    return cfg
}

func printUsageAndExit(_ code: Int32) -> Never {
    let msg = """
    rguard — Native macOS process-tree resource guard (Darwin libproc rusage_info_v4)

    Usage:
      rguard [options] -- <command> [args...]
      SHELL=/path/to/rguard RGUARD_MAX_MEM_MB=4096 ... (transparent shell wrapper mode)

    Options:
      --max-mem-mb <N>          Max physical memory footprint across process tree (default: 4096)
      --max-disk-write-mb <N>   Max cumulative disk bytes written across tree (default: 2048)
      --max-cpu-sec <N>         Max cumulative CPU seconds across tree (optional)
      --timeout-sec <N>         Max wall-clock seconds (optional)
      --poll-ms <N>             Poll interval in milliseconds (default: 200)
      --telemetry-url <URL>     Optional loopback endpoint for live sidecar metrics
    """
    FileHandle.standardError.write(Data((msg + "\n").utf8))
    exit(code)
}

// MARK: - Process Tree Inspection

struct ProcSample {
    let pid: pid_t
    let name: String
    let physFootprintBytes: UInt64
    let diskWrittenBytes: UInt64
    let cpuSeconds: Double
}

func getProcName(_ pid: pid_t) -> String {
    var buf = [CChar](repeating: 0, count: 256)
    let len = proc_name(pid, &buf, UInt32(buf.count))
    if len > 0 {
        return String(cString: buf)
    }
    return "pid-\(pid)"
}

func getDirectChildren(of ppid: pid_t) -> [pid_t] {
    let initialBytes = proc_listchildpids(ppid, nil, 0)
    if initialBytes <= 0 { return [] }
    let count = Int(initialBytes) / MemoryLayout<pid_t>.size + 16
    var pids = [pid_t](repeating: 0, count: count)
    let actualBytes = pids.withUnsafeMutableBytes { ptr in
        proc_listchildpids(ppid, ptr.baseAddress, Int32(ptr.count))
    }
    if actualBytes <= 0 { return [] }
    let actualCount = Int(actualBytes) / MemoryLayout<pid_t>.size
    return Array(pids.prefix(actualCount)).filter { $0 > 0 }
}

private struct AllowFileRecord: Decodable {
    let pid: Int32
    let start_sec: UInt64
    let start_usec: UInt64
}

func isAllowedProcess(_ pid: pid_t, allowDir: String?) -> Bool {
    guard let dir = allowDir, !dir.isEmpty else { return false }
    let filePath = (dir as NSString).appendingPathComponent("\(pid).json")
    guard let data = try? Data(contentsOf: URL(fileURLWithPath: filePath)),
          let rec = try? JSONDecoder().decode(AllowFileRecord.self, from: data),
          rec.pid == pid else {
        return false
    }
    var bsd = proc_bsdinfo()
    let sz = Int32(MemoryLayout<proc_bsdinfo>.size)
    guard proc_pidinfo(pid, PROC_PIDTBSDINFO_FLAVOR, 0, &bsd, sz) == sz else { return false }
    return bsd.pbi_start_tvsec == rec.start_sec && bsd.pbi_start_tvusec == rec.start_usec
}

func collectDescendantPids(root: pid_t) -> [pid_t] {
    let allowDir = ProcessInfo.processInfo.environment["RGUARD_ALLOW_DIR"]
    var visited = Set<pid_t>()
    var queue: [pid_t] = [root]
    var result: [pid_t] = []
    while !queue.isEmpty {
        let cur = queue.removeFirst()
        if visited.contains(cur) { continue }
        visited.insert(cur)
        // Carve out subtrees explicitly granted their own ceiling via `ram-allow` (guarded by rguard-watchdog)
        if isAllowedProcess(cur, allowDir: allowDir) { continue }
        result.append(cur)
        for child in getDirectChildren(of: cur) {
            if !visited.contains(child) {
                queue.append(child)
            }
        }
    }
    return result
}

func sampleProcess(_ pid: pid_t) -> ProcSample? {
    var info = rusage_info_v4()
    let rc: Int32 = withUnsafeMutablePointer(to: &info) { ptr in
        ptr.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { rebound in
            proc_pid_rusage(pid, RUSAGE_INFO_V4, rebound)
        }
    }
    if rc != 0 { return nil }
    // Convert Mach absolute time ticks to seconds
    var tb = mach_timebase_info_data_t()
    mach_timebase_info(&tb)
    let nsPerTick = Double(tb.numer) / Double(tb.denom)
    let cpuSec = Double(info.ri_user_time + info.ri_system_time) * nsPerTick / 1_000_000_000.0
    return ProcSample(
        pid: pid,
        name: getProcName(pid),
        physFootprintBytes: info.ri_phys_footprint,
        diskWrittenBytes: info.ri_diskio_byteswritten,
        cpuSeconds: cpuSec
    )
}

// MARK: - Spawn in Isolated Process Group

func spawnIsolated(_ argv: [String]) -> pid_t? {
    var pid: pid_t = 0
    var attr: posix_spawnattr_t? = nil
    posix_spawnattr_init(&attr)
    defer { posix_spawnattr_destroy(&attr) }

    // Create a brand new process group whose PGID equals the child's PID
    posix_spawnattr_setflags(&attr, Int16(POSIX_SPAWN_SETPGROUP))
    posix_spawnattr_setpgroup(&attr, 0)

    let cArgs: [UnsafeMutablePointer<CChar>?] = argv.map { strdup($0) } + [nil]
    defer { for p in cArgs where p != nil { free(p) } }

    // Mark child environment as already guarded so nested `bash -c` inside the same tree isn't double-wrapped
    setenv("RGUARD_ACTIVE", "1", 1)

    let rc = posix_spawnp(&pid, argv[0], nil, &attr, cArgs, environ)
    if rc != 0 {
        let errStr = String(cString: strerror(rc))
        FileHandle.standardError.write(Data("[rguard] Failed to spawn '\(argv[0])': \(errStr)\n".utf8))
        return nil
    }
    return pid
}

func killTree(rootPid: pid_t, graceMs: UInt32) {
    let pids = collectDescendantPids(root: rootPid)
    // First terminate the entire process group + any escaped descendants
    _ = killpg(rootPid, SIGTERM)
    for p in pids { _ = kill(p, SIGTERM) }

    // Wait up to graceMs for child to exit
    let deadline = Date().addingTimeInterval(Double(graceMs) / 1000.0)
    while Date() < deadline {
        var status: Int32 = 0
        let w = waitpid(rootPid, &status, WNOHANG)
        if w == rootPid || (w == -1 && errno == ECHILD) {
            return
        }
        usleep(50_000)
    }

    // Hard kill remaining processes
    let remaining = collectDescendantPids(root: rootPid)
    _ = killpg(rootPid, SIGKILL)
    for p in remaining { _ = kill(p, SIGKILL) }
    var status: Int32 = 0
    _ = waitpid(rootPid, &status, 0)
}

// MARK: - Telemetry Push (optional, fire-and-forget to local sidecar)

func postTelemetry(_ urlStr: String?, payload: [String: Any]) {
    guard let urlStr = urlStr, let url = URL(string: urlStr) else { return }
    guard let body = try? JSONSerialization.data(withJSONObject: payload) else { return }
    var req = URLRequest(url: url)
    req.httpMethod = "POST"
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.httpBody = body
    req.timeoutInterval = 0.5
    let sem = DispatchSemaphore(value: 0)
    let task = URLSession.shared.dataTask(with: req) { _, _, _ in sem.signal() }
    task.resume()
    _ = sem.wait(timeout: .now() + 0.4)
}

// MARK: - Signal Forwarding

var globalChildPid: pid_t = 0
let sigHandler: @convention(c) (Int32) -> Void = { sig in
    if globalChildPid > 0 {
        _ = killpg(globalChildPid, sig)
    }
}

// MARK: - Main Loop

let cfg = parseArgs(CommandLine.arguments)

signal(SIGINT, sigHandler)
signal(SIGTERM, sigHandler)

guard let childPid = spawnIsolated(cfg.command) else {
    exit(127)
}
globalChildPid = childPid

let startTime = Date()
var peakMemBytes: UInt64 = 0
var seenDiskBytesByPid: [pid_t: UInt64] = [:]
var seenCpuByPid: [pid_t: Double] = [:]
var lastTelemetryAt = Date.distantPast

let maxMemBytes = UInt64(cfg.maxMemMB * 1024.0 * 1024.0)
let maxDiskBytes = UInt64(cfg.maxDiskWriteMB * 1024.0 * 1024.0)

while true {
    var status: Int32 = 0
    let w = waitpid(childPid, &status, WNOHANG)
    if w == childPid {
        // Reap any lingering grandchildren in the process group if desired? Keep normal shell behavior unless violated.
        if (status & 0x7f) == 0 {
            let exitCode = (status >> 8) & 0xff
            exit(exitCode)
        } else {
            let sig = status & 0x7f
            exit(128 + sig)
        }
    } else if w == -1 && errno == ECHILD {
        exit(0)
    }

    let pids = collectDescendantPids(root: childPid)
    var totalMem: UInt64 = 0
    var topOffender: ProcSample? = nil

    for p in pids {
        if let s = sampleProcess(p) {
            totalMem &+= s.physFootprintBytes
            if topOffender == nil || s.physFootprintBytes > topOffender!.physFootprintBytes {
                topOffender = s
            }
            if let prev = seenDiskBytesByPid[p] {
                seenDiskBytesByPid[p] = max(prev, s.diskWrittenBytes)
            } else {
                seenDiskBytesByPid[p] = s.diskWrittenBytes
            }
            if let prevCpu = seenCpuByPid[p] {
                seenCpuByPid[p] = max(prevCpu, s.cpuSeconds)
            } else {
                seenCpuByPid[p] = s.cpuSeconds
            }
        }
    }

    if totalMem > peakMemBytes { peakMemBytes = totalMem }
    let totalDiskBytes = seenDiskBytesByPid.values.reduce(0, &+)
    let totalCpuSec = seenCpuByPid.values.reduce(0.0, +)
    let elapsed = Date().timeIntervalSince(startTime)

    // Push periodic telemetry to sidecar (every 2s) if configured
    if let url = cfg.telemetryUrl, Date().timeIntervalSince(lastTelemetryAt) >= 2.0 {
        lastTelemetryAt = Date()
        postTelemetry(url, payload: [
            "type": "sample",
            "pid": childPid,
            "command": cfg.command.joined(separator: " "),
            "mem_mb": round(Double(totalMem) / 1048576.0 * 10) / 10,
            "peak_mem_mb": round(Double(peakMemBytes) / 1048576.0 * 10) / 10,
            "disk_write_mb": round(Double(totalDiskBytes) / 1048576.0 * 10) / 10,
            "cpu_sec": round(totalCpuSec * 10) / 10,
            "proc_count": pids.count,
            "elapsed_sec": round(elapsed * 10) / 10,
            "limits": [
                "max_mem_mb": cfg.maxMemMB,
                "max_disk_write_mb": cfg.maxDiskWriteMB
            ]
        ])
    }

    var violation: (reason: String, detail: String, hint: String, code: Int32)? = nil

    if cfg.maxMemMB > 0 && totalMem > maxMemBytes {
        let obsMB = Double(totalMem) / 1048576.0
        violation = (
            "memory_limit_exceeded",
            String(format: "limit: %.1f MB | observed_phys_footprint: %.1f MB | peak: %.1f MB",
                   cfg.maxMemMB, obsMB, Double(peakMemBytes) / 1048576.0),
            "Process tree was terminated to protect macOS host stability. Reduce memory footprint (use streaming/chunking, lower concurrency, or fix memory leak) and retry.",
            137
        )
    } else if cfg.maxDiskWriteMB > 0 && totalDiskBytes > maxDiskBytes {
        let obsMB = Double(totalDiskBytes) / 1048576.0
        violation = (
            "disk_write_limit_exceeded",
            String(format: "limit: %.1f MB | observed_disk_written: %.1f MB", cfg.maxDiskWriteMB, obsMB),
            "Process tree wrote excessive data to disk and was terminated. Check for runaway log loops, unbounded temp files, or large archive writes.",
            152
        )
    } else if let maxCpu = cfg.maxCpuSec, totalCpuSec > maxCpu {
        violation = (
            "cpu_time_limit_exceeded",
            String(format: "limit: %.1fs | observed_cpu_sec: %.1fs", maxCpu, totalCpuSec),
            "Process tree exceeded its CPU budget (possible spin loop or runaway worker pool). Reduce parallelism or optimize the loop.",
            152
        )
    } else if let maxWall = cfg.timeoutSec, elapsed > maxWall {
        violation = (
            "wall_timeout_exceeded",
            String(format: "limit: %.1fs | elapsed: %.1fs", maxWall, elapsed),
            "Command exceeded its wall-clock deadline and was terminated. Break the work into smaller steps or run asynchronously.",
            124
        )
    }

    if let v = violation {
        killTree(rootPid: childPid, graceMs: cfg.graceMs)
        let offenderStr: String
        if let top = topOffender {
            offenderStr = String(format: "%@ (pid %d, %.1f MB phys_footprint)",
                                 top.name, top.pid, Double(top.physFootprintBytes) / 1048576.0)
        } else {
            offenderStr = "pid \(childPid)"
        }
        let report = """

        [RESOURCE_GUARD_KILLED]
        reason: \(v.reason)
        \(v.detail)
        elapsed_sec: \(String(format: "%.2f", elapsed)) | tree_procs: \(pids.count)
        top_offender: \(offenderStr)
        command: \(cfg.command.joined(separator: " "))
        hint: \(v.hint)
        [/RESOURCE_GUARD_KILLED]
        """
        FileHandle.standardError.write(Data((report + "\n").utf8))

        postTelemetry(cfg.telemetryUrl, payload: [
            "type": "killed",
            "reason": v.reason,
            "pid": childPid,
            "command": cfg.command.joined(separator: " "),
            "peak_mem_mb": round(Double(peakMemBytes) / 1048576.0 * 10) / 10,
            "disk_write_mb": round(Double(totalDiskBytes) / 1048576.0 * 10) / 10,
            "elapsed_sec": round(elapsed * 10) / 10,
            "offender": offenderStr
        ])
        exit(v.code)
    }

    usleep(cfg.pollMs * 1000)
}
