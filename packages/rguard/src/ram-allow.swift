import Foundation
import Darwin

// MARK: - Darwin libproc declaration

@_silgen_name("proc_pidinfo")
func proc_pidinfo(_ pid: pid_t, _ flavor: Int32, _ arg: UInt64, _ buffer: UnsafeMutableRawPointer?, _ buffersize: Int32) -> Int32

private let PROC_PIDTBSDINFO_FLAVOR: Int32 = 3

struct AllowRecord: Codable {
    let pid: Int32
    let start_sec: UInt64
    let start_usec: UInt64
    let limit_gb: Double
    let note: String
    let created_at: Double
}

func usageAndExit(_ msg: String? = nil, code: Int32 = 2) -> Never {
    if let msg = msg {
        FileHandle.standardError.write(Data("ram-allow: \(msg)\n".utf8))
    }
    FileHandle.standardError.write(Data("""
    usage: ram-allow <limit_gb> [--note TEXT] -- <command> [args...]

    Runs one memory-hungry command with its own RAM ceiling under dsh-vault's
    whole-tree watchdog (`rguard-watchdog`). Writes <RGUARD_ALLOW_DIR>/<pid>.json
    and execs <command> in place (same PID & start time), carving its subtree out
    of the main session budget up to RGUARD_ALLOW_MAX_GB (default 24 GB).
    \n
    """.utf8))
    exit(code)
}

let args = Array(CommandLine.arguments.dropFirst())
if args.first == "-h" || args.first == "--help" {
    usageAndExit(nil, code: 0)
}

guard let dashIdx = args.firstIndex(of: "--") else {
    usageAndExit("missing '--' before command")
}

let optArgs = Array(args[..<dashIdx])
let cmdArgs = Array(args[(dashIdx + 1)...])
guard !cmdArgs.isEmpty else { usageAndExit("no command given after '--'") }
guard !optArgs.isEmpty else { usageAndExit("missing <limit_gb>") }

guard let rawLimit = Double(optArgs[0]), rawLimit.isFinite, rawLimit > 0 else {
    usageAndExit("limit_gb must be a positive number, got '\(optArgs[0])'")
}

var note = ""
var idx = 1
while idx < optArgs.count {
    if optArgs[idx] == "--note", idx + 1 < optArgs.count {
        note = optArgs[idx + 1]
        idx += 2
    } else {
        usageAndExit("unexpected option '\(optArgs[idx])'")
    }
}

let env = ProcessInfo.processInfo.environment
let capGB = env["RGUARD_ALLOW_MAX_GB"].flatMap(Double.init) ?? 24.0
if rawLimit > capGB {
    usageAndExit("requested \(rawLimit) GB exceeds allow_max_gb cap (\(capGB) GB)")
}

let allowDir: String
if let d = env["RGUARD_ALLOW_DIR"], !d.isEmpty {
    allowDir = d
} else if let stateDir = env["DSH_VAULT_STATE_DIR"], !stateDir.isEmpty {
    allowDir = (stateDir as NSString).appendingPathComponent("ram-allow")
} else {
    usageAndExit("RGUARD_ALLOW_DIR is not set (run inside an unlocked dsh-vault session)")
}

// Read our own exact kernel start time so rguard-watchdog can verify PID identity
let myPid = getpid()
var bsd = proc_bsdinfo()
let bsdSize = Int32(MemoryLayout<proc_bsdinfo>.size)
guard proc_pidinfo(myPid, PROC_PIDTBSDINFO_FLAVOR, 0, &bsd, bsdSize) == bsdSize else {
    usageAndExit("failed to query own proc_bsdinfo", code: 1)
}

let fm = FileManager.default
do {
    try fm.createDirectory(atPath: allowDir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    let rec = AllowRecord(
        pid: myPid,
        start_sec: bsd.pbi_start_tvsec,
        start_usec: bsd.pbi_start_tvusec,
        limit_gb: rawLimit,
        note: note,
        created_at: Date().timeIntervalSince1970
    )
    let data = try JSONEncoder().encode(rec)
    let targetPath = (allowDir as NSString).appendingPathComponent("\(myPid).json")
    let tmpPath = (allowDir as NSString).appendingPathComponent(".\(myPid).tmp")
    try data.write(to: URL(fileURLWithPath: tmpPath), options: .atomic)
    try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: tmpPath)
    _ = rename(tmpPath, targetPath)
} catch {
    usageAndExit("failed to write allowance file: \(error.localizedDescription)", code: 1)
}

// Prevent nested bin/shims/bash `rguard` from applying the lower default per-command limit
setenv("RGUARD_ACTIVE", "1", 1)

// Exec command in place so PID & pbi_start_tvsec/tvusec remain identical!
let cArgs: [UnsafeMutablePointer<CChar>?] = cmdArgs.map { strdup($0) } + [nil]
execvp(cmdArgs[0], cArgs)
let errStr = String(cString: strerror(errno))
let targetPath = (allowDir as NSString).appendingPathComponent("\(myPid).json")
try? fm.removeItem(atPath: targetPath)
FileHandle.standardError.write(Data("ram-allow: execvp('\(cmdArgs[0])') failed: \(errStr)\n".utf8))
exit(127)
