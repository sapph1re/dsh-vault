import AppKit
import SwiftUI
import Foundation
import Darwin

// MARK: - Notch-Friendly Single-Icon Vector Menu Bar Logo (18x18pt template, ZERO text)

func makeVaultMenubarIcon(unlocked: Bool) -> NSImage {
    let size = NSSize(width: 18, height: 18)
    let img = NSImage(size: size, flipped: false) { _ in
        NSColor.black.setStroke()
        NSColor.black.setFill()

        // Symmetric pointy-top hexagon matching the DSH Vault app logo
        let hex = NSBezierPath()
        hex.move(to: NSPoint(x: 9.0, y: 16.6))
        hex.line(to: NSPoint(x: 15.6, y: 12.8))
        hex.line(to: NSPoint(x: 15.6, y: 5.2))
        hex.line(to: NSPoint(x: 9.0, y: 1.4))
        hex.line(to: NSPoint(x: 2.4, y: 5.2))
        hex.line(to: NSPoint(x: 2.4, y: 12.8))
        hex.close()
        hex.lineWidth = 1.55
        hex.lineJoinStyle = .round
        hex.stroke()

        // Keyhole core: solid = locked, hollow ring + spark dot = unlocked
        let head = NSBezierPath(ovalIn: NSRect(x: 7.0, y: 8.8, width: 4.0, height: 4.0))
        if unlocked {
            head.lineWidth = 1.4
            head.stroke()
            let spark = NSBezierPath(ovalIn: NSRect(x: 7.9, y: 4.6, width: 2.2, height: 2.2))
            spark.fill()
        } else {
            head.fill()
            let stem = NSBezierPath()
            stem.move(to: NSPoint(x: 8.1, y: 9.4))
            stem.line(to: NSPoint(x: 9.9, y: 9.4))
            stem.line(to: NSPoint(x: 10.4, y: 4.9))
            stem.line(to: NSPoint(x: 7.6, y: 4.9))
            stem.close()
            stem.fill()
        }
        return true
    }
    img.isTemplate = true
    return img
}

// MARK: - Persistent Vault Registry & User Preferences (paths & settings only, NEVER passphrases)

struct VaultRegistry: Codable {
    var vaults: [String]
    var lastSelected: String?
}

enum LaunchMode: String, Codable, CaseIterable {
    case encrypted = "Encrypted Vault"
    case standard = "Standard (~/.dsh)"
}

struct UserPrefs: Codable {
    var ramLimitMB: String = "4096"
    var diskLimitMB: String = "2048"
    var autoLockOnSleep: Bool = true
    var enableSidecar: Bool = true
    var guardAgentBash: Bool = true
    var launchMode: LaunchMode = .encrypted

    init(
        ramLimitMB: String = "4096",
        diskLimitMB: String = "2048",
        autoLockOnSleep: Bool = true,
        enableSidecar: Bool = true,
        guardAgentBash: Bool = true,
        launchMode: LaunchMode = .encrypted
    ) {
        self.ramLimitMB = ramLimitMB
        self.diskLimitMB = diskLimitMB
        self.autoLockOnSleep = autoLockOnSleep
        self.enableSidecar = enableSidecar
        self.guardAgentBash = guardAgentBash
        self.launchMode = launchMode
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.ramLimitMB = (try? c.decode(String.self, forKey: .ramLimitMB)) ?? "4096"
        self.diskLimitMB = (try? c.decode(String.self, forKey: .diskLimitMB)) ?? "2048"
        self.autoLockOnSleep = (try? c.decode(Bool.self, forKey: .autoLockOnSleep)) ?? true
        self.enableSidecar = (try? c.decode(Bool.self, forKey: .enableSidecar)) ?? true
        self.guardAgentBash = (try? c.decode(Bool.self, forKey: .guardAgentBash)) ?? true
        self.launchMode = (try? c.decode(LaunchMode.self, forKey: .launchMode)) ?? .encrypted
    }
}

final class VaultStore {
    let configDir: URL
    let fileURL: URL
    let prefsURL: URL

    init() {
        let home = FileManager.default.homeDirectoryForCurrentUser
        self.configDir = home.appendingPathComponent(".config/dsh-vault", isDirectory: true)
        self.fileURL = configDir.appendingPathComponent("vaults.json")
        self.prefsURL = configDir.appendingPathComponent("prefs.json")
        try? FileManager.default.createDirectory(at: configDir, withIntermediateDirectories: true)
    }

    func loadPrefs() -> UserPrefs {
        guard let data = try? Data(contentsOf: prefsURL),
              let prefs = try? JSONDecoder().decode(UserPrefs.self, from: data) else {
            return UserPrefs()
        }
        return prefs
    }

    func savePrefs(_ prefs: UserPrefs) {
        if let data = try? JSONEncoder().encode(prefs) {
            try? data.write(to: prefsURL, options: .atomic)
        }
    }

    func load() -> VaultRegistry {
        guard let data = try? Data(contentsOf: fileURL),
              let reg = try? JSONDecoder().decode(VaultRegistry.self, from: data) else {
            return VaultRegistry(vaults: [], lastSelected: nil)
        }
        return reg
    }

    func save(_ reg: VaultRegistry) {
        if let data = try? JSONEncoder().encode(reg) {
            try? data.write(to: fileURL, options: .atomic)
        }
    }

    func addVault(_ path: String) -> VaultRegistry {
        var reg = load()
        let normalized = path.hasSuffix(".sparsebundle") ? path : "\(path).sparsebundle"
        if !reg.vaults.contains(normalized) {
            reg.vaults.insert(normalized, at: 0)
        }
        reg.lastSelected = normalized
        save(reg)
        return reg
    }

    func removeVault(_ path: String) -> VaultRegistry {
        var reg = load()
        reg.vaults.removeAll { $0 == path }
        if reg.lastSelected == path {
            reg.lastSelected = reg.vaults.first
        }
        save(reg)
        return reg
    }

    func setLastSelected(_ path: String?) {
        var reg = load()
        reg.lastSelected = path
        save(reg)
    }
}

func resolveRepoRoot() -> String {
    if let envRoot = ProcessInfo.processInfo.environment["DSH_VAULT_REPO_ROOT"], !envRoot.isEmpty {
        return envRoot
    }
    if let plistRoot = Bundle.main.object(forInfoDictionaryKey: "DSHVaultRepoRoot") as? String, !plistRoot.isEmpty {
        return plistRoot
    }
    return FileManager.default.currentDirectoryPath
}

func resolveNodeBinary() -> String {
    for c in ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"] {
        if FileManager.default.isExecutableFile(atPath: c) { return c }
    }
    return "/usr/bin/env"
}

// MARK: - Observable App Model

enum MainTab: String, CaseIterable {
    case unlock = "Launch"
    case create = "New Vault"
}

enum AuditBadgeState {
    case idle, running, passed, failed
}

enum LockReason {
    case user, sleep, screenLock
}

@MainActor
final class VaultController: ObservableObject {
    let store = VaultStore()
    let repoRoot = resolveRepoRoot()
    let sidecarUrl = "http://127.0.0.1:43118"

    @Published var selectedTab: MainTab = .unlock
    @Published var launchMode: LaunchMode = .encrypted { didSet { persistPrefs() } }
    @Published var vaults: [String] = []
    @Published var selectedVault: String = ""
    @Published var unlockPassphrase: String = ""
    @Published var ramLimitMB: String = "4096" { didSet { persistPrefs() } }
    @Published var diskLimitMB: String = "2048" { didSet { persistPrefs() } }
    @Published var autoLockOnSleep: Bool = true { didSet { persistPrefs(); onMenuStateChange?() } }
    @Published var enableSidecar: Bool = true { didSet { persistPrefs() } }
    @Published var guardAgentBash: Bool = true { didSet { persistPrefs() } }
    var lastValidRamMB: String = "4096"
    var lastValidDiskMB: String = "2048"
    private var isHydratingPrefs = false

    // Create Vault fields
    @Published var newVaultName: String = "main"
    @Published var newVaultFolder: String = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Vaults").path
    @Published var newVaultSize: String = "50g"
    @Published var newPassphrase: String = ""
    @Published var confirmPassphrase: String = ""
    @Published var importExistingDsh: Bool = true
    @Published var isCreating: Bool = false

    // Runtime state
    @Published var activeVaultName: String? = nil
    @Published var activeSessionIsEncrypted: Bool = true
    @Published var isLaunching: Bool = false
    @Published var isLocking: Bool = false
    @Published var auditState: AuditBadgeState = .idle
    @Published var showLogDrawer: Bool = false
    @Published var lastStatusLine: String = "Ready · All vaults encrypted at rest"
    @Published var logLines: [String] = []
    @Published var errorBanner: String? = nil
    @Published var infoBanner: String? = nil

    var activeProcess: Process? = nil
    var expectedLockReasons: [Int32: LockReason] = [:]
    var suppressReopenOnTermination: Bool = false
    var onMenuStateChange: (() -> Void)? = nil
    var onHideWindow: (() -> Void)? = nil
    var onShowWindow: (() -> Void)? = nil

    init() {
        loadSavedPrefs()
        reloadVaults()
    }

    func loadSavedPrefs() {
        isHydratingPrefs = true
        let p = store.loadPrefs()
        ramLimitMB = sanitizePositiveInt(p.ramLimitMB, fallback: "4096")
        diskLimitMB = sanitizePositiveInt(p.diskLimitMB, fallback: "2048")
        lastValidRamMB = ramLimitMB
        lastValidDiskMB = diskLimitMB
        autoLockOnSleep = p.autoLockOnSleep
        enableSidecar = p.enableSidecar
        guardAgentBash = p.guardAgentBash
        launchMode = p.launchMode
        isHydratingPrefs = false
    }

    func persistPrefs() {
        guard !isHydratingPrefs else { return }
        let p = UserPrefs(
            ramLimitMB: sanitizePositiveInt(ramLimitMB, fallback: lastValidRamMB),
            diskLimitMB: sanitizePositiveInt(diskLimitMB, fallback: lastValidDiskMB),
            autoLockOnSleep: autoLockOnSleep,
            enableSidecar: enableSidecar,
            guardAgentBash: guardAgentBash,
            launchMode: launchMode
        )
        store.savePrefs(p)
    }

    func sanitizePositiveInt(_ raw: String, fallback: String) -> String {
        let digits = raw.filter { $0.isNumber }
        if let val = Int(digits), val >= 64 {
            return String(min(val, 1_048_576))
        }
        return fallback
    }

    func commitRamLimit() {
        let clean = sanitizePositiveInt(ramLimitMB, fallback: lastValidRamMB)
        lastValidRamMB = clean
        ramLimitMB = clean
        persistPrefs()
    }

    func revertRamLimit() {
        ramLimitMB = lastValidRamMB
    }

    func commitDiskLimit() {
        let clean = sanitizePositiveInt(diskLimitMB, fallback: lastValidDiskMB)
        lastValidDiskMB = clean
        diskLimitMB = clean
        persistPrefs()
    }

    func revertDiskLimit() {
        diskLimitMB = lastValidDiskMB
    }

    func reloadVaults() {
        let reg = store.load()
        // Auto-discover any ~/Vaults/*.sparsebundle if registry is empty
        var merged = reg.vaults
        let defaultDir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Vaults")
        if let items = try? FileManager.default.contentsOfDirectory(atPath: defaultDir.path) {
            for item in items where item.hasSuffix(".sparsebundle") {
                let full = defaultDir.appendingPathComponent(item).path
                if !merged.contains(full) { merged.append(full) }
            }
        }
        self.vaults = merged
        if let last = reg.lastSelected, merged.contains(last) {
            self.selectedVault = last
        } else if let first = merged.first {
            self.selectedVault = first
        } else {
            self.selectedVault = ""
        }
    }

    func addExistingVault() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        panel.prompt = "Add Vault"
        panel.message = "Select an existing .sparsebundle encrypted vault"
        if panel.runModal() == .OK, let url = panel.url {
            _ = store.addVault(url.path)
            reloadVaults()
            appendLog("Added vault: \(url.lastPathComponent)")
        }
    }

    func pickCreateFolder() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.canCreateDirectories = true
        panel.prompt = "Select Folder"
        if panel.runModal() == .OK, let url = panel.url {
            newVaultFolder = url.path
        }
    }

    func createVault() {
        errorBanner = nil
        let name = newVaultName.trimmingCharacters(in: .whitespacesAndNewlines)
        let folder = newVaultFolder.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, !folder.isEmpty else {
            errorBanner = "Enter a vault name and destination folder."
            return
        }
        guard newPassphrase.count >= 8 else {
            errorBanner = "Passphrase must be at least 8 characters."
            return
        }
        guard newPassphrase == confirmPassphrase else {
            errorBanner = "Passphrases do not match."
            return
        }

        let targetPath = URL(fileURLWithPath: folder).appendingPathComponent(name).path
        let pass = newPassphrase
        isCreating = true
        appendLog("Creating AES-256 APFS vault \(name).sparsebundle (\(newVaultSize))...")

        var args = [
            "\(repoRoot)/packages/vault/bin/dsh-vault.mjs",
            "init",
            targetPath,
            "--size", newVaultSize,
        ]
        if importExistingDsh { args.append("--import-existing") }

        runNodeTask(args: args, extraEnv: ["DSH_VAULT_PASSPHRASE": pass]) { [weak self] code in
            guard let self = self else { return }
            self.isCreating = false
            self.newPassphrase = ""
            self.confirmPassphrase = ""
            if code == 0 {
                _ = self.store.addVault(targetPath)
                self.reloadVaults()
                self.selectedTab = .unlock
                self.appendLog("Created encrypted vault: \(name).sparsebundle")
            } else {
                self.errorBanner = "Vault creation failed (exit \(code)). Open log for details."
                self.showLogDrawer = true
            }
        }
    }

    func unlockAndLaunch() {
        errorBanner = nil
        infoBanner = nil
        guard activeProcess == nil else { return }
        guard !selectedVault.isEmpty else {
            errorBanner = "Create or select a vault first."
            return
        }
        guard !unlockPassphrase.isEmpty else {
            errorBanner = "Enter your vault passphrase."
            return
        }

        let pass = unlockPassphrase
        unlockPassphrase = ""
        store.setLastSelected(selectedVault)

        let vaultName = URL(fileURLWithPath: selectedVault).deletingPathExtension().lastPathComponent
        isLaunching = true
        suppressReopenOnTermination = false
        activeSessionIsEncrypted = true
        activeVaultName = vaultName
        onMenuStateChange?()
        appendLog("Unlocking \(vaultName) & launching DeepSeek Harness...")

        var args = [
            "\(repoRoot)/packages/vault/bin/dsh-vault.mjs",
            "open",
            selectedVault,
            "--no-menubar",
            "--max-mem-mb", ramLimitMB.isEmpty ? "4096" : ramLimitMB,
            "--max-disk-write-mb", diskLimitMB.isEmpty ? "2048" : diskLimitMB,
        ]
        if !enableSidecar { args.append("--no-sidecar") }
        if !guardAgentBash { args.append("--no-rguard-bash") }

        let proc = buildNodeProcess(args: args, extraEnv: ["DSH_VAULT_PASSPHRASE": pass])
        let pipe = Pipe()
        proc.standardOutput = pipe
        proc.standardError = pipe
        pipe.fileHandleForReading.readabilityHandler = { [weak self] fh in
            let data = fh.availableData
            if data.isEmpty { return }
            if let text = String(data: data, encoding: .utf8) {
                Task { @MainActor in
                    self?.appendLog(text, raw: true)
                }
            }
        }

        proc.terminationHandler = { [weak self] p in
            pipe.fileHandleForReading.readabilityHandler = nil
            Task { @MainActor in
                guard let self = self else { return }
                let expectedReason = self.expectedLockReasons.removeValue(forKey: p.processIdentifier)
                let wasExpectedLock = (expectedReason != nil) || self.isLocking
                self.activeProcess = nil
                self.activeVaultName = nil
                self.isLaunching = false
                self.isLocking = false
                self.onMenuStateChange?()
                if let reason = expectedReason {
                    switch reason {
                    case .sleep:
                        self.infoBanner = "Vault auto-locked & encrypted when Mac went to sleep."
                        self.appendLog("Vault auto-locked & detached on sleep.")
                    case .screenLock:
                        self.infoBanner = "Vault auto-locked & encrypted when screen locked."
                        self.appendLog("Vault auto-locked & detached on screen lock.")
                    case .user:
                        self.appendLog("Vault locked & detached.")
                    }
                } else if p.terminationStatus != 0 && !wasExpectedLock {
                    self.errorBanner = "Vault closed with status \(p.terminationStatus). Check passphrase or log."
                    self.showLogDrawer = true
                    self.appendLog("Vault locked & detached (exit \(p.terminationStatus)).")
                } else {
                    self.appendLog("Vault locked & detached (exit \(p.terminationStatus)).")
                }
                if !self.suppressReopenOnTermination {
                    self.onShowWindow?()
                }
                self.suppressReopenOnTermination = false
            }
        }

        do {
            try proc.run()
            activeProcess = proc
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.8) { [weak self] in
                guard let self = self else { return }
                self.isLaunching = false
                if self.activeProcess != nil {
                    self.onHideWindow?()
                }
            }
        } catch {
            activeVaultName = nil
            isLaunching = false
            onMenuStateChange?()
            errorBanner = error.localizedDescription
        }
    }

    func launchStandard() {
        errorBanner = nil
        infoBanner = nil
        guard activeProcess == nil else { return }

        isLaunching = true
        suppressReopenOnTermination = false
        activeSessionIsEncrypted = false
        activeVaultName = "Standard (~/.dsh)"
        onMenuStateChange?()
        appendLog("Launching DeepSeek Harness in Standard (~/.dsh) mode with Sidecar + rguard + watchdog...")

        var args = [
            "\(repoRoot)/packages/vault/bin/dsh-vault.mjs",
            "plain",
            "--max-mem-mb", ramLimitMB.isEmpty ? "4096" : ramLimitMB,
            "--max-disk-write-mb", diskLimitMB.isEmpty ? "2048" : diskLimitMB,
        ]
        if !enableSidecar { args.append("--no-sidecar") }
        if !guardAgentBash { args.append("--no-rguard-bash") }

        let proc = buildNodeProcess(args: args)
        let pipe = Pipe()
        proc.standardOutput = pipe
        proc.standardError = pipe
        pipe.fileHandleForReading.readabilityHandler = { [weak self] fh in
            let data = fh.availableData
            if data.isEmpty { return }
            if let text = String(data: data, encoding: .utf8) {
                Task { @MainActor in
                    self?.appendLog(text, raw: true)
                }
            }
        }

        proc.terminationHandler = { [weak self] p in
            pipe.fileHandleForReading.readabilityHandler = nil
            Task { @MainActor in
                guard let self = self else { return }
                let expectedReason = self.expectedLockReasons.removeValue(forKey: p.processIdentifier)
                let wasUserStop = (expectedReason != nil) || self.isLocking
                self.activeProcess = nil
                self.activeVaultName = nil
                self.activeSessionIsEncrypted = true
                self.isLaunching = false
                self.isLocking = false
                self.onMenuStateChange?()
                if p.terminationStatus != 0 && !wasUserStop {
                    self.errorBanner = "Standard session exited with status \(p.terminationStatus). Check Activity Log."
                    self.showLogDrawer = true
                }
                self.appendLog("Standard (~/.dsh) session stopped (exit \(p.terminationStatus)).")
                if !self.suppressReopenOnTermination {
                    self.onShowWindow?()
                }
                self.suppressReopenOnTermination = false
            }
        }

        do {
            try proc.run()
            activeProcess = proc
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.8) { [weak self] in
                guard let self = self else { return }
                self.isLaunching = false
                if self.activeProcess != nil {
                    self.onHideWindow?()
                }
            }
        } catch {
            activeVaultName = nil
            activeSessionIsEncrypted = true
            isLaunching = false
            onMenuStateChange?()
            errorBanner = error.localizedDescription
        }
    }

    func lockActiveVault(reason: LockReason = .user) {
        guard !isLocking else { return }
        guard let proc = activeProcess, proc.isRunning else {
            activeProcess = nil
            activeVaultName = nil
            isLocking = false
            onMenuStateChange?()
            return
        }
        let wasEncrypted = activeSessionIsEncrypted
        let pid = proc.processIdentifier
        expectedLockReasons[pid] = reason
        isLocking = true
        onMenuStateChange?()
        appendLog(wasEncrypted ? "Locking & unmounting active vault..." : "Stopping Standard (~/.dsh) session...")
        proc.terminate()

        // Safety fallback: if cleanup ever hangs >8s, force-reset UI (& run `dsh-vault lock` for encrypted vaults)
        let vaultToLock = selectedVault
        DispatchQueue.main.asyncAfter(deadline: .now() + 8.0) { [weak self] in
            guard let self = self, self.isLocking else { return }
            if let p = self.activeProcess, p.isRunning {
                kill(p.processIdentifier, SIGKILL)
            }
            if wasEncrypted && !vaultToLock.isEmpty {
                self.runNodeTask(args: ["\(self.repoRoot)/packages/vault/bin/dsh-vault.mjs", "lock", vaultToLock]) { _ in }
            }
            if reason == .sleep {
                self.infoBanner = "Vault auto-locked & encrypted when Mac went to sleep."
            } else if reason == .screenLock {
                self.infoBanner = "Vault auto-locked & encrypted when screen locked."
            }
            self.activeProcess = nil
            self.activeVaultName = nil
            self.activeSessionIsEncrypted = true
            self.isLocking = false
            self.onMenuStateChange?()
        }
    }

    func openEncryptedWorkspace() {
        let link = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("DSH-Vault-Active")
        if FileManager.default.fileExists(atPath: link.path) {
            NSWorkspace.shared.open(link)
        } else {
            appendLog("Unlock a vault first — ~/DSH-Vault-Active appears automatically when unlocked.")
        }
    }

    func stopSyncOnQuit() {
        suppressReopenOnTermination = true
        guard let proc = activeProcess, proc.isRunning else { return }
        proc.terminate()
        let deadline = Date().addingTimeInterval(5.0)
        while proc.isRunning && Date() < deadline {
            usleep(100_000)
        }
    }

    func runPrivacyAudit() {
        errorBanner = nil
        auditState = .running
        appendLog("Running privacy & MCP audit on installed DeepSeek Harness...")
        runNodeTask(args: ["\(repoRoot)/packages/upgrade-audit/src/audit-config.mjs"]) { [weak self] code in
            guard let self = self else { return }
            self.auditState = (code == 0) ? .passed : .failed
            if code != 0 {
                self.errorBanner = "Privacy audit detected an issue — inspect Activity Log."
                self.showLogDrawer = true
            }
        }
    }

    func openDashboard() {
        if let url = URL(string: sidecarUrl) {
            NSWorkspace.shared.open(url)
        }
    }

    func buildNodeProcess(args: [String], extraEnv: [String: String] = [:]) -> Process {
        let nodeBin = resolveNodeBinary()
        let proc = Process()
        if nodeBin == "/usr/bin/env" {
            proc.executableURL = URL(fileURLWithPath: "/usr/bin/env")
            proc.arguments = ["node"] + args
        } else {
            proc.executableURL = URL(fileURLWithPath: nodeBin)
            proc.arguments = args
        }
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
        for (k, v) in extraEnv { env[k] = v }
        proc.environment = env
        proc.currentDirectoryURL = URL(fileURLWithPath: repoRoot)
        return proc
    }

    func runNodeTask(args: [String], extraEnv: [String: String] = [:], completion: @escaping (Int32) -> Void) {
        let proc = buildNodeProcess(args: args, extraEnv: extraEnv)
        let pipe = Pipe()
        proc.standardOutput = pipe
        proc.standardError = pipe
        pipe.fileHandleForReading.readabilityHandler = { [weak self] fh in
            let data = fh.availableData
            if data.isEmpty { return }
            if let text = String(data: data, encoding: .utf8) {
                Task { @MainActor in self?.appendLog(text, raw: true) }
            }
        }
        proc.terminationHandler = { p in
            pipe.fileHandleForReading.readabilityHandler = nil
            Task { @MainActor in completion(p.terminationStatus) }
        }
        do {
            try proc.run()
        } catch {
            appendLog("Failed to spawn node: \(error.localizedDescription)")
            completion(1)
        }
    }

    func appendLog(_ text: String, raw: Bool = false) {
        let lines = text.split(separator: "\n", omittingEmptySubsequences: true).map(String.init)
        let stamp = Self.timeStr()
        for l in lines {
            let entry = raw ? l : "[\(stamp)] \(l)"
            logLines.append(entry)
            lastStatusLine = l
        }
        if logLines.count > 200 {
            logLines = Array(logLines.suffix(200))
        }
    }

    static func timeStr() -> String {
        let f = DateFormatter()
        f.dateFormat = "HH:mm:ss"
        return f.string(from: Date())
    }
}

// MARK: - Modern macOS SwiftUI Design System

struct GlassCard<Content: View>: View {
    let content: Content
    init(@ViewBuilder content: () -> Content) { self.content = content() }

    var body: some View {
        content
            .padding(14)
            .background(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(.ultraThinMaterial)
                    .overlay(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .strokeBorder(Color.white.opacity(0.09), lineWidth: 1)
                    )
            )
    }
}

struct AppLogoBadge: View {
    var body: some View {
        Group {
            if let icon = NSApp.applicationIconImage {
                Image(nsImage: icon)
                    .resizable()
                    .interpolation(.high)
                    .frame(width: 40, height: 40)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .shadow(color: Color.cyan.opacity(0.22), radius: 8, y: 2)
            } else {
                ZStack {
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(LinearGradient(colors: [Color(red: 0.08, green: 0.14, blue: 0.28), Color(red: 0.04, green: 0.06, blue: 0.12)], startPoint: .topLeading, endPoint: .bottomTrailing))
                    Image(systemName: "lock.shield.fill")
                        .font(.system(size: 20, weight: .semibold))
                        .foregroundStyle(LinearGradient(colors: [.cyan, .blue], startPoint: .top, endPoint: .bottom))
                }
                .frame(width: 40, height: 40)
            }
        }
    }
}

enum InputFocus: Hashable {
    case passphrase, ramLimit, diskLimit
}

struct VaultManagerView: View {
    @ObservedObject var vm: VaultController
    @FocusState private var focusedField: InputFocus?

    var body: some View {
        VStack(spacing: 14) {
            headerSection

            if let err = vm.errorBanner {
                HStack(spacing: 8) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(.orange)
                    Text(err)
                        .font(.system(size: 12))
                        .lineLimit(2)
                    Spacer()
                    Button { vm.errorBanner = nil } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 10, weight: .bold))
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(RoundedRectangle(cornerRadius: 9).fill(Color.orange.opacity(0.14)))
                .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Color.orange.opacity(0.35), lineWidth: 1))
            } else if let info = vm.infoBanner {
                HStack(spacing: 8) {
                    Image(systemName: "lock.shield.fill")
                        .foregroundStyle(Color(red: 0.25, green: 0.72, blue: 0.96))
                    Text(info)
                        .font(.system(size: 12))
                        .lineLimit(2)
                    Spacer()
                    Button { vm.infoBanner = nil } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 10, weight: .bold))
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(RoundedRectangle(cornerRadius: 9).fill(Color.cyan.opacity(0.12)))
                .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Color.cyan.opacity(0.30), lineWidth: 1))
            }

            if vm.selectedTab == .unlock {
                unlockTab
            } else {
                createTab
            }

            footerLogSection
        }
        .padding(.horizontal, 20)
        .padding(.top, 30)
        .padding(.bottom, 16)
        .frame(width: 540)
        .contentShape(Rectangle())
        .onTapGesture {
            if focusedField != nil {
                focusedField = nil
            }
        }
        .onChange(of: focusedField) { oldValue, newValue in
            if oldValue == .ramLimit && newValue != .ramLimit {
                vm.commitRamLimit()
            }
            if oldValue == .diskLimit && newValue != .diskLimit {
                vm.commitDiskLimit()
            }
        }
        .background(
            LinearGradient(
                colors: [
                    Color(red: 0.06, green: 0.08, blue: 0.13),
                    Color(red: 0.04, green: 0.05, blue: 0.09),
                ],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            .ignoresSafeArea()
        )
        .preferredColorScheme(.dark)
    }

    // MARK: Header

    var headerSection: some View {
        HStack(spacing: 12) {
            AppLogoBadge()

            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 8) {
                    Text("DSH Vault")
                        .font(.system(size: 17, weight: .semibold, design: .rounded))
                    statusPill
                }
                Text("Encrypted DeepSeek Harness · Zero Telemetry")
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
            }

            Spacer()

            Picker("", selection: $vm.selectedTab) {
                ForEach(MainTab.allCases, id: \.self) { tab in
                    Text(tab.rawValue).tag(tab)
                }
            }
            .pickerStyle(.segmented)
            .frame(width: 162)
        }
    }

    var statusPill: some View {
        let active = vm.activeVaultName != nil
        let isEnc = vm.activeSessionIsEncrypted
        let accent: Color = !active ? Color.secondary : (isEnc ? Color.green : Color.cyan)
        let label: String = !active ? "Locked" : (isEnc ? "Unlocked · \(vm.activeVaultName!)" : "Standard · ~/.dsh")
        return HStack(spacing: 5) {
            Circle()
                .fill(active ? accent : Color.secondary.opacity(0.7))
                .frame(width: 6, height: 6)
            Text(label)
                .font(.system(size: 10.5, weight: .medium))
                .foregroundStyle(accent)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(Capsule().fill((active ? accent : Color.white).opacity(0.11)))
    }

    // MARK: Launch Tab (Encrypted Vault or Standard ~/.dsh)

    var unlockTab: some View {
        VStack(spacing: 12) {
            GlassCard {
                VStack(alignment: .leading, spacing: 12) {
                    // Launch mode switcher
                    Picker("", selection: $vm.launchMode) {
                        ForEach(LaunchMode.allCases, id: \.self) { m in
                            Text(m.rawValue).tag(m)
                        }
                    }
                    .pickerStyle(.segmented)
                    .disabled(vm.activeVaultName != nil)

                    if vm.launchMode == .encrypted {
                        // Vault selector row
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                Label("Encrypted Vault", systemImage: "externaldrive.badge.checkmark")
                                    .font(.system(size: 11.5, weight: .medium))
                                    .foregroundStyle(.secondary)
                                Spacer()
                                Button { vm.addExistingVault() } label: {
                                    Label("Add Existing…", systemImage: "folder.badge.plus")
                                        .font(.system(size: 11, weight: .medium))
                                }
                                .buttonStyle(.plain)
                                .foregroundStyle(.cyan)
                            }

                            if vm.vaults.isEmpty {
                                HStack {
                                    Text("No vaults found yet.")
                                        .font(.system(size: 12.5))
                                        .foregroundStyle(.secondary)
                                    Spacer()
                                    Button("Create First Vault") { vm.selectedTab = .create }
                                        .font(.system(size: 11.5, weight: .medium))
                                }
                                .padding(.vertical, 4)
                            } else {
                                Picker("", selection: $vm.selectedVault) {
                                    ForEach(vm.vaults, id: \.self) { path in
                                        Text(URL(fileURLWithPath: path).deletingPathExtension().lastPathComponent + "  —  " + abbreviatePath(path))
                                            .tag(path)
                                    }
                                }
                                .labelsHidden()
                                .frame(maxWidth: .infinity)
                            }
                        }

                        Divider().opacity(0.25)

                        // Passphrase input
                        VStack(alignment: .leading, spacing: 6) {
                            Label("Passphrase", systemImage: "key.fill")
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(.secondary)

                            HStack(spacing: 8) {
                                SecureField("Enter APFS vault passphrase", text: $vm.unlockPassphrase)
                                    .textFieldStyle(.plain)
                                    .font(.system(size: 13))
                                    .focused($focusedField, equals: .passphrase)
                                    .onSubmit { vm.unlockAndLaunch() }
                                    .disabled(vm.activeVaultName != nil)
                            }
                            .padding(.horizontal, 10)
                            .padding(.vertical, 8)
                            .background(
                                RoundedRectangle(cornerRadius: 8, style: .continuous)
                                    .fill(Color.black.opacity(0.32))
                                    .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.white.opacity(0.12), lineWidth: 1))
                            )
                        }
                    } else {
                        // Standard unencrypted ~/.dsh mode card
                        VStack(alignment: .leading, spacing: 7) {
                            HStack(spacing: 8) {
                                Image(systemName: "folder.badge.gearshape")
                                    .font(.system(size: 16))
                                    .foregroundStyle(.teal)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("Standard Unencrypted Environment (~/.dsh)")
                                        .font(.system(size: 12.5, weight: .semibold))
                                    Text("No passphrase needed · Uses your normal projects & ~/.dsh sessions")
                                        .font(.system(size: 11))
                                        .foregroundStyle(.secondary)
                                }
                            }
                            Text("Attaches Sidecar (MCP · Wakeups · Driver↔Nav · Nested Sessions), per-command rguard, whole-tree RAM watchdog & ram-allow. Restores ~/.dsh cleanly on exit.")
                                .font(.system(size: 11))
                                .foregroundStyle(.secondary.opacity(0.9))
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(
                            RoundedRectangle(cornerRadius: 9, style: .continuous)
                                .fill(Color.teal.opacity(0.08))
                                .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Color.teal.opacity(0.24), lineWidth: 1))
                        )
                    }
                }
            }

            // Protection & rguard card
            GlassCard {
                VStack(alignment: .leading, spacing: 10) {
                    HStack(spacing: 12) {
                        limitField(
                            icon: "memorychip",
                            label: "rguard RAM Limit",
                            unit: "MB",
                            text: $vm.ramLimitMB,
                            focusTag: .ramLimit,
                            onCommit: { vm.commitRamLimit(); focusedField = nil },
                            onRevert: { vm.revertRamLimit(); focusedField = nil }
                        )
                        limitField(
                            icon: "internaldrive",
                            label: "Disk Write Limit",
                            unit: "MB",
                            text: $vm.diskLimitMB,
                            focusTag: .diskLimit,
                            onCommit: { vm.commitDiskLimit(); focusedField = nil },
                            onRevert: { vm.revertDiskLimit(); focusedField = nil }
                        )
                    }

                    Divider().opacity(0.22)

                    if vm.launchMode == .encrypted {
                        Toggle(isOn: $vm.autoLockOnSleep) {
                            Label("Auto-lock & unmount on Sleep or Screen Lock", systemImage: "moon.zzz.fill")
                                .font(.system(size: 12))
                        }
                        .toggleStyle(.switch)
                        .controlSize(.small)
                    }

                    Toggle(isOn: $vm.enableSidecar) {
                        Label("Start Sidecar (MCP · Wakeups · Driver↔Nav · Sessions)", systemImage: "sparkles")
                            .font(.system(size: 12))
                    }
                    .toggleStyle(.switch)
                    .controlSize(.small)

                    Toggle(isOn: $vm.guardAgentBash) {
                        Label("Auto-guard bash commands (+ Whole-Tree Watchdog & ram-allow)", systemImage: "shield.lefthalf.filled")
                            .font(.system(size: 12))
                    }
                    .toggleStyle(.switch)
                    .controlSize(.small)
                }
            }

            // Primary CTA & Secondary actions
            HStack(spacing: 10) {
                if vm.activeVaultName != nil {
                    Button { vm.lockActiveVault() } label: {
                        HStack(spacing: 6) {
                            if vm.isLocking {
                                ProgressView().controlSize(.small)
                            } else {
                                Image(systemName: vm.activeSessionIsEncrypted ? "lock.fill" : "stop.circle.fill")
                            }
                            Text(
                                vm.isLocking
                                    ? (vm.activeSessionIsEncrypted ? "Locking & Auditing..." : "Stopping Session...")
                                    : (vm.activeSessionIsEncrypted ? "Lock & Unmount Now" : "Stop Standard Session")
                            )
                            .fontWeight(.semibold)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 10)
                        .background(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .fill(LinearGradient(colors: [Color.red.opacity(0.85), Color.orange.opacity(0.8)], startPoint: .leading, endPoint: .trailing))
                        )
                    }
                    .buttonStyle(.plain)
                    .disabled(vm.isLocking)
                    .opacity(vm.isLocking ? 0.7 : 1.0)

                    if vm.activeSessionIsEncrypted {
                        Button { vm.openEncryptedWorkspace() } label: {
                            Label("Vault Dir", systemImage: "folder.fill")
                                .font(.system(size: 12, weight: .medium))
                                .padding(.horizontal, 11)
                                .padding(.vertical, 10)
                                .background(RoundedRectangle(cornerRadius: 10).fill(Color.white.opacity(0.09)))
                        }
                        .buttonStyle(.plain)
                    }

                    Button { vm.openDashboard() } label: {
                        Label("Panel", systemImage: "rectangle.grid.2x2")
                            .font(.system(size: 12, weight: .medium))
                            .padding(.horizontal, 11)
                            .padding(.vertical, 10)
                            .background(RoundedRectangle(cornerRadius: 10).fill(Color.white.opacity(0.09)))
                    }
                    .buttonStyle(.plain)
                } else if vm.launchMode == .encrypted {
                    Button { vm.unlockAndLaunch() } label: {
                        HStack(spacing: 7) {
                            if vm.isLaunching {
                                ProgressView().controlSize(.small)
                            } else {
                                Image(systemName: "lock.open.fill")
                            }
                            Text(vm.isLaunching ? "Unlocking..." : "Unlock & Launch DeepSeek Harness")
                                .fontWeight(.semibold)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 10)
                        .background(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .fill(LinearGradient(
                                    colors: [Color(red: 0.14, green: 0.56, blue: 0.98), Color(red: 0.08, green: 0.72, blue: 0.85)],
                                    startPoint: .topLeading,
                                    endPoint: .bottomTrailing
                                ))
                        )
                        .shadow(color: Color.cyan.opacity(0.25), radius: 10, y: 3)
                    }
                    .buttonStyle(.plain)
                    .disabled(vm.vaults.isEmpty || vm.isLaunching)
                    .opacity(vm.vaults.isEmpty ? 0.45 : 1.0)
                } else {
                    Button { vm.launchStandard() } label: {
                        HStack(spacing: 7) {
                            if vm.isLaunching {
                                ProgressView().controlSize(.small)
                            } else {
                                Image(systemName: "play.fill")
                            }
                            Text(vm.isLaunching ? "Launching..." : "Launch Standard DeepSeek Harness")
                                .fontWeight(.semibold)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 10)
                        .background(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .fill(LinearGradient(
                                    colors: [Color(red: 0.07, green: 0.66, blue: 0.56), Color(red: 0.09, green: 0.58, blue: 0.78)],
                                    startPoint: .topLeading,
                                    endPoint: .bottomTrailing
                                ))
                        )
                        .shadow(color: Color.teal.opacity(0.25), radius: 10, y: 3)
                    }
                    .buttonStyle(.plain)
                    .disabled(vm.isLaunching)
                }

                Button { vm.runPrivacyAudit() } label: {
                    HStack(spacing: 5) {
                        auditIcon
                        Text("Audit")
                            .font(.system(size: 12, weight: .medium))
                    }
                    .padding(.horizontal, 13)
                    .padding(.vertical, 10)
                    .background(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .fill(Color.white.opacity(0.08))
                            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Color.white.opacity(0.10), lineWidth: 1))
                    )
                }
                .buttonStyle(.plain)
                .disabled(vm.auditState == .running)
            }
        }
    }

    @ViewBuilder
    var auditIcon: some View {
        switch vm.auditState {
        case .idle:
            Image(systemName: "checkmark.shield").foregroundStyle(.cyan)
        case .running:
            ProgressView().controlSize(.mini)
        case .passed:
            Image(systemName: "checkmark.shield.fill").foregroundStyle(.green)
        case .failed:
            Image(systemName: "exclamationmark.shield.fill").foregroundStyle(.red)
        }
    }

    func limitField(
        icon: String,
        label: String,
        unit: String,
        text: Binding<String>,
        focusTag: InputFocus,
        onCommit: @escaping () -> Void,
        onRevert: @escaping () -> Void
    ) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 5) {
                Image(systemName: icon)
                    .font(.system(size: 11.5))
                    .foregroundStyle(.cyan)
                Text(label)
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: true, vertical: false)
                Spacer()
            }
            HStack(spacing: 6) {
                TextField("", text: text)
                    .textFieldStyle(.plain)
                    .font(.system(size: 13, weight: .medium, design: .monospaced))
                    .focused($focusedField, equals: focusTag)
                    .onChange(of: text.wrappedValue) { _, newVal in
                        let filtered = newVal.filter { $0.isNumber }
                        if filtered != newVal { text.wrappedValue = filtered }
                    }
                    .onSubmit { onCommit() }
                    .onExitCommand { onRevert() }
                Text(unit)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(.secondary)
            }
            .padding(.horizontal, 9)
            .padding(.vertical, 6)
            .background(
                RoundedRectangle(cornerRadius: 7, style: .continuous)
                    .fill(Color.black.opacity(0.32))
                    .overlay(
                        RoundedRectangle(cornerRadius: 7)
                            .strokeBorder(focusedField == focusTag ? Color.cyan.opacity(0.65) : Color.white.opacity(0.10), lineWidth: 1)
                    )
            )
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity)
        .background(RoundedRectangle(cornerRadius: 9).fill(Color.white.opacity(0.04)))
    }

    // MARK: Create Vault Tab

    var createTab: some View {
        VStack(spacing: 12) {
            GlassCard {
                VStack(alignment: .leading, spacing: 11) {
                    HStack(spacing: 10) {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Vault Name").font(.system(size: 11, weight: .medium)).foregroundStyle(.secondary)
                            TextField("main", text: $vm.newVaultName)
                                .textFieldStyle(.plain)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 7)
                                .background(RoundedRectangle(cornerRadius: 8).fill(Color.black.opacity(0.32)))
                        }
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Max Size").font(.system(size: 11, weight: .medium)).foregroundStyle(.secondary)
                            Picker("", selection: $vm.newVaultSize) {
                                ForEach(["20g", "50g", "100g", "200g"], id: \.self) { Text($0).tag($0) }
                            }
                            .labelsHidden()
                            .frame(width: 84)
                        }
                    }

                    VStack(alignment: .leading, spacing: 4) {
                        Text("Destination Folder").font(.system(size: 11, weight: .medium)).foregroundStyle(.secondary)
                        HStack(spacing: 8) {
                            TextField("", text: $vm.newVaultFolder)
                                .textFieldStyle(.plain)
                                .font(.system(size: 12, design: .monospaced))
                                .padding(.horizontal, 10)
                                .padding(.vertical, 7)
                                .background(RoundedRectangle(cornerRadius: 8).fill(Color.black.opacity(0.32)))
                            Button("Choose…") { vm.pickCreateFolder() }
                                .font(.system(size: 11.5, weight: .medium))
                        }
                    }

                    Divider().opacity(0.22)

                    HStack(spacing: 10) {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Passphrase (8+ chars)").font(.system(size: 11, weight: .medium)).foregroundStyle(.secondary)
                            SecureField("Passphrase", text: $vm.newPassphrase)
                                .textFieldStyle(.plain)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 7)
                                .background(RoundedRectangle(cornerRadius: 8).fill(Color.black.opacity(0.32)))
                        }
                        VStack(alignment: .leading, spacing: 4) {
                            HStack {
                                Text("Confirm").font(.system(size: 11, weight: .medium)).foregroundStyle(.secondary)
                                Spacer()
                                if !vm.confirmPassphrase.isEmpty {
                                    Image(systemName: vm.newPassphrase == vm.confirmPassphrase ? "checkmark.circle.fill" : "xmark.circle.fill")
                                        .font(.system(size: 11))
                                        .foregroundStyle(vm.newPassphrase == vm.confirmPassphrase ? .green : .red)
                                }
                            }
                            SecureField("Re-enter", text: $vm.confirmPassphrase)
                                .textFieldStyle(.plain)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 7)
                                .background(RoundedRectangle(cornerRadius: 8).fill(Color.black.opacity(0.32)))
                        }
                    }

                    Toggle(isOn: $vm.importExistingDsh) {
                        Label("Import Venice/provider profile & API keys from ~/.dsh", systemImage: "square.and.arrow.down")
                            .font(.system(size: 12))
                    }
                    .toggleStyle(.switch)
                    .controlSize(.small)
                }
            }

            Button { vm.createVault() } label: {
                HStack(spacing: 7) {
                    if vm.isCreating {
                        ProgressView().controlSize(.small)
                    } else {
                        Image(systemName: "plus.circle.fill")
                    }
                    Text(vm.isCreating ? "Creating AES-256 Vault..." : "Create AES-256 Encrypted Vault")
                        .fontWeight(.semibold)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 10)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(LinearGradient(
                            colors: [Color(red: 0.14, green: 0.56, blue: 0.98), Color(red: 0.08, green: 0.72, blue: 0.85)],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        ))
                )
            }
            .buttonStyle(.plain)
            .disabled(vm.isCreating)
        }
    }

    // MARK: Collapsible Activity Footer

    var footerLogSection: some View {
        VStack(spacing: 6) {
            Button {
                withAnimation(.easeInOut(duration: 0.18)) {
                    vm.showLogDrawer.toggle()
                }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: vm.showLogDrawer ? "chevron.down" : "chevron.right")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(.secondary)
                    Text(vm.lastStatusLine)
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    Spacer()
                    Text(vm.showLogDrawer ? "Hide Log" : "Activity Log")
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundStyle(.cyan.opacity(0.85))
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(RoundedRectangle(cornerRadius: 8).fill(Color.white.opacity(0.04)))
            }
            .buttonStyle(.plain)

            if vm.showLogDrawer {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 2) {
                        ForEach(Array(vm.logLines.enumerated()), id: \.offset) { _, line in
                            Text(line)
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundStyle(.white.opacity(0.82))
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                    .padding(8)
                }
                .frame(height: 118)
                .background(
                    RoundedRectangle(cornerRadius: 8)
                        .fill(Color.black.opacity(0.42))
                        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.white.opacity(0.08), lineWidth: 1))
                )
            }
        }
    }

    func abbreviatePath(_ p: String) -> String {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        return p.hasPrefix(home) ? "~" + p.dropFirst(home.count) : p
    }
}

// MARK: - AppDelegate (Window + Single-Icon Menu Bar + Sleep/Screen-Lock Auto-Lock)

@MainActor
final class DshVaultAppDelegate: NSObject, NSApplicationDelegate {
    let vm = VaultController()
    var window: NSWindow!
    var statusItem: NSStatusItem!
    var statusHeaderItem: NSMenuItem!
    var launchStandardMenuItem: NSMenuItem!
    var autoLockMenuItem: NSMenuItem!
    var lockMenuItem: NSMenuItem!

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupMenuBar()
        setupWindow()
        registerSleepAndLockObservers()

        vm.onMenuStateChange = { [weak self] in self?.syncMenuBar() }
        vm.onHideWindow = { [weak self] in self?.window.orderOut(nil) }
        vm.onShowWindow = { [weak self] in self?.showManagerWindow() }
        syncMenuBar()

        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showManagerWindow()
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        vm.stopSyncOnQuit()
    }

    func setupWindow() {
        let hosting = NSHostingView(rootView: VaultManagerView(vm: vm))
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 540, height: 500),
            styleMask: [.titled, .closable, .miniaturizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        window.title = "DSH Vault"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.isMovableByWindowBackground = true
        window.backgroundColor = NSColor(red: 0.05, green: 0.06, blue: 0.10, alpha: 1.0)
        window.contentView = hosting
        window.isReleasedWhenClosed = false
        window.center()
    }

    func setupMenuBar() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let btn = statusItem.button {
            btn.title = ""
            btn.image = makeVaultMenubarIcon(unlocked: false)
            btn.imagePosition = .imageOnly
            btn.toolTip = "DSH Vault — All Vaults Locked"
        }

        let menu = NSMenu()
        statusHeaderItem = NSMenuItem(title: "DSH Vault · Locked", action: nil, keyEquivalent: "")
        statusHeaderItem.isEnabled = false
        menu.addItem(statusHeaderItem)
        menu.addItem(NSMenuItem.separator())

        let showItem = NSMenuItem(title: "Open DSH Vault Manager", action: #selector(showManagerWindow), keyEquivalent: "m")
        showItem.target = self
        menu.addItem(showItem)

        launchStandardMenuItem = NSMenuItem(title: "Launch Standard (~/.dsh, Unencrypted)", action: #selector(launchStandardFromMenu), keyEquivalent: "s")
        launchStandardMenuItem.target = self
        menu.addItem(launchStandardMenuItem)

        let wsItem = NSMenuItem(title: "Open Encrypted Workspace (~/DSH-Vault-Active)", action: #selector(openWorkspace), keyEquivalent: "w")
        wsItem.target = self
        menu.addItem(wsItem)

        let dashItem = NSMenuItem(title: "Open Sidecar Dashboard", action: #selector(openDashboard), keyEquivalent: "d")
        dashItem.target = self
        menu.addItem(dashItem)

        let auditItem = NSMenuItem(title: "Run Privacy Audit", action: #selector(runAuditFromMenu), keyEquivalent: "")
        auditItem.target = self
        menu.addItem(auditItem)

        autoLockMenuItem = NSMenuItem(title: "Auto-Lock on Sleep / Screen Lock", action: #selector(toggleAutoLock), keyEquivalent: "")
        autoLockMenuItem.target = self
        autoLockMenuItem.state = .on
        menu.addItem(autoLockMenuItem)

        menu.addItem(NSMenuItem.separator())

        lockMenuItem = NSMenuItem(title: "Lock & Unmount Vault Now", action: #selector(lockNow), keyEquivalent: "l")
        lockMenuItem.target = self
        lockMenuItem.isEnabled = false
        menu.addItem(lockMenuItem)

        let quitItem = NSMenuItem(title: "Quit DSH Vault", action: #selector(quitApp), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)

        statusItem.menu = menu
    }

    func syncMenuBar() {
        let active = vm.activeVaultName != nil
        let isEnc = vm.activeSessionIsEncrypted
        if let btn = statusItem.button {
            btn.title = ""
            btn.image = makeVaultMenubarIcon(unlocked: active)
            btn.toolTip = !active
                ? "DSH Vault — All Vaults Locked"
                : (isEnc ? "DSH Vault — Unlocked: \(vm.activeVaultName!)" : "DSH Vault — Running Standard (~/.dsh)")
        }
        statusHeaderItem?.title = !active
            ? "DSH Vault · All Vaults Locked"
            : (isEnc ? "DSH Vault · Unlocked (\(vm.activeVaultName!))" : "DSH Vault · Standard (~/.dsh)")
        launchStandardMenuItem?.isEnabled = !active
        lockMenuItem?.title = (active && !isEnc) ? "Stop Standard Session" : "Lock & Unmount Vault Now"
        lockMenuItem?.isEnabled = active
        autoLockMenuItem?.state = vm.autoLockOnSleep ? .on : .off
    }

    func registerSleepAndLockObservers() {
        NSWorkspace.shared.notificationCenter.addObserver(
            self,
            selector: #selector(handleSleepOrLock(_:)),
            name: NSWorkspace.willSleepNotification,
            object: nil
        )
        DistributedNotificationCenter.default().addObserver(
            self,
            selector: #selector(handleSleepOrLock(_:)),
            name: NSNotification.Name("com.apple.screenIsLocked"),
            object: nil
        )
    }

    @objc func handleSleepOrLock(_ note: Notification) {
        // Only auto-lock encrypted APFS vaults on sleep/lock — never kill unencrypted standard sessions!
        guard vm.autoLockOnSleep, vm.activeVaultName != nil, vm.activeSessionIsEncrypted else { return }
        let reason: LockReason = (note.name == NSWorkspace.willSleepNotification) ? .sleep : .screenLock
        vm.suppressReopenOnTermination = true
        vm.appendLog("System event (\(note.name.rawValue)) — auto-locking vault...")
        vm.lockActiveVault(reason: reason)
    }

    @objc func launchStandardFromMenu() {
        vm.launchMode = .standard
        vm.launchStandard()
    }

    @objc func showManagerWindow() {
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    @objc func openWorkspace() { vm.openEncryptedWorkspace() }

    @objc func openDashboard() { vm.openDashboard() }

    @objc func runAuditFromMenu() {
        showManagerWindow()
        vm.runPrivacyAudit()
    }

    @objc func toggleAutoLock() {
        vm.autoLockOnSleep.toggle()
        syncMenuBar()
    }

    @objc func lockNow() { vm.lockActiveVault() }

    @objc func quitApp() {
        vm.stopSyncOnQuit()
        NSApp.terminate(nil)
    }
}

if CommandLine.arguments.contains("--version") {
    print("DSH Vault GUI 0.5.0")
    exit(0)
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
    let delegate = DshVaultAppDelegate()
    app.delegate = delegate
    app.run()
}
