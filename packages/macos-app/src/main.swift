import AppKit
import Foundation
import Darwin

// MARK: - Persistent Vault Registry (stores paths only, NEVER passphrases)

struct VaultRegistry: Codable {
    var vaults: [String]
    var lastSelected: String?
}

final class VaultStore {
    let configDir: URL
    let fileURL: URL

    init() {
        let home = FileManager.default.homeDirectoryForCurrentUser
        self.configDir = home.appendingPathComponent(".config/dsh-vault", isDirectory: true)
        self.fileURL = configDir.appendingPathComponent("vaults.json")
        try? FileManager.default.createDirectory(at: configDir, withIntermediateDirectories: true)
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

    func setLastSelected(_ path: String?) {
        var reg = load()
        reg.lastSelected = path
        save(reg)
    }
}

// MARK: - Helper to find repo root & node binary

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
    let candidates = [
        "/opt/homebrew/bin/node",
        "/usr/local/bin/node",
        "/usr/bin/node",
    ]
    for c in candidates where FileManager.default.isExecutableFile(atPath: c) {
        return c
    }
    return "/usr/bin/env"
}

// MARK: - Main App Controller (GUI Window + Menu Bar + Sleep/Lock Auto-Unmount)

final class DshVaultAppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    let store = VaultStore()
    let repoRoot = resolveRepoRoot()
    let sidecarUrl = "http://127.0.0.1:43118"

    var window: NSWindow!
    var statusItem: NSStatusItem!
    var autoLockMenuItem: NSMenuItem!
    var statusHeaderItem: NSMenuItem!
    var lockMenuItem: NSMenuItem!

    // Tab 1: Unlock & Launch
    var vaultPopup: NSPopUpButton!
    var unlockPassField: NSSecureTextField!
    var ramLimitField: NSTextField!
    var diskLimitField: NSTextField!
    var autoLockCheckbox: NSButton!
    var sidecarCheckbox: NSButton!
    var wrapShellCheckbox: NSButton!
    var unlockButton: NSButton!
    var lockButton: NSButton!
    var auditButton: NSButton!
    var dashboardButton: NSButton!

    // Tab 2: Create New Vault
    var createNameField: NSTextField!
    var createFolderField: NSTextField!
    var createSizePopup: NSPopUpButton!
    var createPassField: NSSecureTextField!
    var createConfirmField: NSSecureTextField!
    var importExistingCheckbox: NSButton!
    var createButton: NSButton!

    // Shared output console
    var logView: NSTextView!
    var tabView: NSTabView!

    // Active running launcher process
    var activeLauncherProcess: Process?
    var activeVaultName: String?

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupMenuBar()
        setupMainWindow()
        refreshVaultList()
        registerSleepAndLockObservers()

        appendLog("DSH Vault ready. Repo: \(repoRoot)")
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showManagerWindow()
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        stopActiveVaultSync()
    }

    // MARK: - Menu Bar

    func setupMenuBar() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        updateMenuBarTitle()

        let menu = NSMenu()
        statusHeaderItem = NSMenuItem(title: "Status: Locked", action: nil, keyEquivalent: "")
        statusHeaderItem.isEnabled = false
        menu.addItem(statusHeaderItem)
        menu.addItem(NSMenuItem.separator())

        let showItem = NSMenuItem(title: "Show DSH Vault Manager", action: #selector(showManagerWindow), keyEquivalent: "m")
        showItem.target = self
        menu.addItem(showItem)

        let dashItem = NSMenuItem(title: "Open Sidecar Dashboard", action: #selector(openDashboard), keyEquivalent: "d")
        dashItem.target = self
        menu.addItem(dashItem)

        autoLockMenuItem = NSMenuItem(title: "Auto-Lock on Sleep / Screen Lock", action: #selector(toggleAutoLockFromMenu), keyEquivalent: "")
        autoLockMenuItem.target = self
        autoLockMenuItem.state = .on
        menu.addItem(autoLockMenuItem)

        menu.addItem(NSMenuItem.separator())

        lockMenuItem = NSMenuItem(title: "🔒 Lock & Unmount Active Vault", action: #selector(lockActiveVault), keyEquivalent: "l")
        lockMenuItem.target = self
        lockMenuItem.isEnabled = false
        menu.addItem(lockMenuItem)

        let quitItem = NSMenuItem(title: "Quit DSH Vault", action: #selector(quitApp), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)

        statusItem.menu = menu
    }

    func updateMenuBarTitle() {
        if let name = activeVaultName {
            statusItem.button?.title = "🔓 \(name)"
            statusHeaderItem?.title = "Unlocked: \(name)"
            lockMenuItem?.isEnabled = true
            lockButton?.isEnabled = true
            unlockButton?.isEnabled = false
        } else {
            statusItem.button?.title = "🔒 DSH Vault"
            statusHeaderItem?.title = "Status: All Vaults Locked"
            lockMenuItem?.isEnabled = false
            lockButton?.isEnabled = false
            unlockButton?.isEnabled = true
        }
    }

    // MARK: - Main GUI Window

    func setupMainWindow() {
        let rect = NSRect(x: 0, y: 0, width: 580, height: 520)
        window = NSWindow(
            contentRect: rect,
            styleMask: [.titled, .closable, .miniaturizable],
            backing: .buffered,
            defer: false
        )
        window.title = "DSH Vault — Encrypted DeepSeek Harness Launcher"
        window.center()
        window.isReleasedWhenClosed = false
        window.delegate = self

        let root = NSView(frame: rect)
        window.contentView = root

        // Tab View (top 315px)
        tabView = NSTabView(frame: NSRect(x: 16, y: 185, width: 548, height: 320))
        let unlockTab = NSTabViewItem(identifier: "unlock")
        unlockTab.label = "Unlock & Launch"
        unlockTab.view = buildUnlockTabView()

        let createTab = NSTabViewItem(identifier: "create")
        createTab.label = "+ Create New Vault"
        createTab.view = buildCreateTabView()

        tabView.addTabViewItem(unlockTab)
        tabView.addTabViewItem(createTab)
        root.addSubview(tabView)

        // Log label + ScrollView (bottom 170px)
        let logLabel = makeLabel("Activity & Audit Log", frame: NSRect(x: 20, y: 160, width: 200, height: 18), bold: true)
        root.addSubview(logLabel)

        let scroll = NSScrollView(frame: NSRect(x: 16, y: 16, width: 548, height: 140))
        scroll.hasVerticalScroller = true
        scroll.borderType = .bezelBorder
        logView = NSTextView(frame: scroll.bounds)
        logView.isEditable = false
        logView.font = NSFont.monospacedSystemFont(ofSize: 11, weight: .regular)
        logView.autoresizingMask = [.width, .height]
        scroll.documentView = logView
        root.addSubview(scroll)
    }

    func buildUnlockTabView() -> NSView {
        let v = NSView(frame: NSRect(x: 0, y: 0, width: 520, height: 280))

        v.addSubview(makeLabel("Encrypted Vault:", frame: NSRect(x: 16, y: 238, width: 120, height: 20)))
        vaultPopup = NSPopUpButton(frame: NSRect(x: 136, y: 234, width: 256, height: 26), pullsDown: false)
        vaultPopup.target = self
        vaultPopup.action = #selector(vaultSelectionChanged)
        v.addSubview(vaultPopup)

        let addBtn = NSButton(title: "Add Existing…", target: self, action: #selector(pickExistingVault))
        addBtn.frame = NSRect(x: 400, y: 233, width: 114, height: 28)
        addBtn.bezelStyle = .rounded
        v.addSubview(addBtn)

        v.addSubview(makeLabel("Passphrase:", frame: NSRect(x: 16, y: 198, width: 120, height: 20)))
        unlockPassField = NSSecureTextField(frame: NSRect(x: 136, y: 196, width: 378, height: 24))
        unlockPassField.placeholderString = "Enter APFS vault passphrase"
        unlockPassField.target = self
        unlockPassField.action = #selector(unlockAndLaunch)
        v.addSubview(unlockPassField)

        v.addSubview(makeLabel("rguard RAM (MB):", frame: NSRect(x: 16, y: 158, width: 120, height: 20)))
        ramLimitField = NSTextField(frame: NSRect(x: 136, y: 156, width: 90, height: 24))
        ramLimitField.stringValue = "4096"
        v.addSubview(ramLimitField)

        v.addSubview(makeLabel("Disk Write (MB):", frame: NSRect(x: 246, y: 158, width: 110, height: 20)))
        diskLimitField = NSTextField(frame: NSRect(x: 360, y: 156, width: 90, height: 24))
        diskLimitField.stringValue = "2048"
        v.addSubview(diskLimitField)

        autoLockCheckbox = NSButton(checkboxWithTitle: "Auto-lock & unmount on Sleep / Screen Lock", target: self, action: #selector(syncAutoLockFromCheckbox))
        autoLockCheckbox.frame = NSRect(x: 16, y: 122, width: 320, height: 20)
        autoLockCheckbox.state = .on
        v.addSubview(autoLockCheckbox)

        sidecarCheckbox = NSButton(checkboxWithTitle: "Start Sidecar (MCP, Wakeups, Driver↔Navigator, Nested Sessions)", target: nil, action: nil)
        sidecarCheckbox.frame = NSRect(x: 16, y: 98, width: 470, height: 20)
        sidecarCheckbox.state = .on
        v.addSubview(sidecarCheckbox)

        wrapShellCheckbox = NSButton(checkboxWithTitle: "Wrap default SHELL globally with rguard", target: nil, action: nil)
        wrapShellCheckbox.frame = NSRect(x: 16, y: 74, width: 350, height: 20)
        wrapShellCheckbox.state = .off
        v.addSubview(wrapShellCheckbox)

        unlockButton = NSButton(title: "🔓 Unlock & Launch DeepSeek Harness", target: self, action: #selector(unlockAndLaunch))
        unlockButton.frame = NSRect(x: 16, y: 26, width: 250, height: 34)
        unlockButton.bezelStyle = .rounded
        unlockButton.keyEquivalent = "\r"
        v.addSubview(unlockButton)

        lockButton = NSButton(title: "🔒 Lock Now", target: self, action: #selector(lockActiveVault))
        lockButton.frame = NSRect(x: 274, y: 26, width: 108, height: 34)
        lockButton.bezelStyle = .rounded
        lockButton.isEnabled = false
        v.addSubview(lockButton)

        auditButton = NSButton(title: "🛡 Privacy Audit", target: self, action: #selector(runPrivacyAudit))
        auditButton.frame = NSRect(x: 388, y: 26, width: 126, height: 34)
        auditButton.bezelStyle = .rounded
        v.addSubview(auditButton)

        return v
    }

    func buildCreateTabView() -> NSView {
        let v = NSView(frame: NSRect(x: 0, y: 0, width: 520, height: 280))

        v.addSubview(makeLabel("Vault Name:", frame: NSRect(x: 16, y: 238, width: 120, height: 20)))
        createNameField = NSTextField(frame: NSRect(x: 136, y: 236, width: 220, height: 24))
        createNameField.stringValue = "main"
        v.addSubview(createNameField)

        v.addSubview(makeLabel("Max Size:", frame: NSRect(x: 370, y: 238, width: 66, height: 20)))
        createSizePopup = NSPopUpButton(frame: NSRect(x: 438, y: 234, width: 76, height: 26), pullsDown: false)
        createSizePopup.addItems(withTitles: ["20g", "50g", "100g", "200g"])
        createSizePopup.selectItem(withTitle: "50g")
        v.addSubview(createSizePopup)

        v.addSubview(makeLabel("Folder:", frame: NSRect(x: 16, y: 198, width: 120, height: 20)))
        let defaultVaultsDir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Vaults").path
        createFolderField = NSTextField(frame: NSRect(x: 136, y: 196, width: 286, height: 24))
        createFolderField.stringValue = defaultVaultsDir
        v.addSubview(createFolderField)

        let chooseBtn = NSButton(title: "Choose…", target: self, action: #selector(pickCreateFolder))
        chooseBtn.frame = NSRect(x: 428, y: 195, width: 86, height: 28)
        chooseBtn.bezelStyle = .rounded
        v.addSubview(chooseBtn)

        v.addSubview(makeLabel("Passphrase:", frame: NSRect(x: 16, y: 158, width: 120, height: 20)))
        createPassField = NSSecureTextField(frame: NSRect(x: 136, y: 156, width: 378, height: 24))
        createPassField.placeholderString = "Minimum 8 characters"
        v.addSubview(createPassField)

        v.addSubview(makeLabel("Confirm:", frame: NSRect(x: 16, y: 122, width: 120, height: 20)))
        createConfirmField = NSSecureTextField(frame: NSRect(x: 136, y: 120, width: 378, height: 24))
        createConfirmField.placeholderString = "Re-enter passphrase"
        v.addSubview(createConfirmField)

        importExistingCheckbox = NSButton(checkboxWithTitle: "Import existing provider profile & keys from ~/.dsh (Venice, models, .env)", target: nil, action: nil)
        importExistingCheckbox.frame = NSRect(x: 16, y: 84, width: 495, height: 20)
        importExistingCheckbox.state = .on
        v.addSubview(importExistingCheckbox)

        createButton = NSButton(title: "✨ Create AES-256 Encrypted Vault", target: self, action: #selector(createNewVault))
        createButton.frame = NSRect(x: 16, y: 26, width: 260, height: 34)
        createButton.bezelStyle = .rounded
        v.addSubview(createButton)

        return v
    }

    func makeLabel(_ text: String, frame: NSRect, bold: Bool = false) -> NSTextField {
        let tf = NSTextField(labelWithString: text)
        tf.frame = frame
        if bold { tf.font = NSFont.boldSystemFont(ofSize: 12) }
        return tf
    }

    // MARK: - Vault List Management

    func refreshVaultList() {
        let reg = store.load()
        vaultPopup.removeAllItems()
        if reg.vaults.isEmpty {
            vaultPopup.addItem(withTitle: "(No vaults yet — create one in '+ Create New Vault')")
            vaultPopup.isEnabled = false
        } else {
            vaultPopup.isEnabled = true
            vaultPopup.addItems(withTitles: reg.vaults)
            if let last = reg.lastSelected, reg.vaults.contains(last) {
                vaultPopup.selectItem(withTitle: last)
            }
        }
    }

    @objc func vaultSelectionChanged() {
        if let sel = vaultPopup.titleOfSelectedItem, sel.hasSuffix(".sparsebundle") {
            store.setLastSelected(sel)
        }
    }

    @objc func pickExistingVault() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        panel.prompt = "Add Vault"
        panel.message = "Select an existing .sparsebundle encrypted vault"
        if panel.runModal() == .OK, let url = panel.url {
            _ = store.addVault(url.path)
            refreshVaultList()
            appendLog("Added vault: \(url.path)")
        }
    }

    @objc func pickCreateFolder() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.canCreateDirectories = true
        panel.prompt = "Select Folder"
        if panel.runModal() == .OK, let url = panel.url {
            createFolderField.stringValue = url.path
        }
    }

    // MARK: - Actions

    @objc func createNewVault() {
        let name = createNameField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        let folder = createFolderField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        let size = createSizePopup.titleOfSelectedItem ?? "50g"
        let pass = createPassField.stringValue
        let confirm = createConfirmField.stringValue

        guard !name.isEmpty, !folder.isEmpty else {
            showAlert("Missing Info", "Please provide a vault name and destination folder.")
            return
        }
        guard pass.count >= 8 else {
            showAlert("Weak Passphrase", "Passphrase must be at least 8 characters.")
            return
        }
        guard pass == confirm else {
            showAlert("Mismatch", "Passphrases do not match.")
            return
        }

        let targetPath = URL(fileURLWithPath: folder).appendingPathComponent(name).path
        let importFlag = importExistingCheckbox.state == .on

        createButton.isEnabled = false
        appendLog("Creating AES-256 APFS vault at \(targetPath).sparsebundle (\(size))...")

        var args = [
            "\(repoRoot)/packages/vault/bin/dsh-vault.mjs",
            "init",
            targetPath,
            "--size", size,
        ]
        if importFlag { args.append("--import-existing") }

        runNodeTask(args: args, extraEnv: ["DSH_VAULT_PASSPHRASE": pass]) { [weak self] code in
            guard let self = self else { return }
            self.createButton.isEnabled = true
            self.createPassField.stringValue = ""
            self.createConfirmField.stringValue = ""

            if code == 0 {
                _ = self.store.addVault(targetPath)
                self.refreshVaultList()
                self.tabView.selectTabViewItem(at: 0)
                self.appendLog("✅ Vault created successfully! Enter your passphrase on 'Unlock & Launch' to start.")
            } else {
                self.showAlert("Creation Failed", "Could not create vault (exit \(code)). See Activity Log below.")
            }
        }
    }

    @objc func unlockAndLaunch() {
        guard activeLauncherProcess == nil else {
            appendLog("A vault is already active.")
            return
        }
        guard let selected = vaultPopup.titleOfSelectedItem, selected.hasSuffix(".sparsebundle") else {
            showAlert("No Vault Selected", "Create a new vault or click 'Add Existing…' first.")
            return
        }
        let pass = unlockPassField.stringValue
        guard !pass.isEmpty else {
            showAlert("Passphrase Required", "Enter your vault passphrase to unlock.")
            return
        }

        let ramMB = ramLimitField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        let diskMB = diskLimitField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        let vaultName = URL(fileURLWithPath: selected).deletingPathExtension().lastPathComponent

        unlockPassField.stringValue = ""
        activeVaultName = vaultName
        updateMenuBarTitle()
        appendLog("Unlocking \(vaultName) and starting DeepSeek Harness...")

        var args = [
            "\(repoRoot)/packages/vault/bin/dsh-vault.mjs",
            "open",
            selected,
            "--no-menubar", // This app IS the menubar & sleep-lock owner!
            "--max-mem-mb", ramMB.isEmpty ? "4096" : ramMB,
            "--max-disk-write-mb", diskMB.isEmpty ? "2048" : diskMB,
        ]
        if sidecarCheckbox.state == .off { args.append("--no-sidecar") }
        if wrapShellCheckbox.state == .on { args.append("--wrap-shell") }

        let proc = buildNodeProcess(args: args, extraEnv: ["DSH_VAULT_PASSPHRASE": pass])
        let pipe = Pipe()
        proc.standardOutput = pipe
        proc.standardError = pipe
        pipe.fileHandleForReading.readabilityHandler = { [weak self] fh in
            let data = fh.availableData
            if data.isEmpty { return }
            if let text = String(data: data, encoding: .utf8) {
                DispatchQueue.main.async { self?.appendLog(text, raw: true) }
            }
        }

        proc.terminationHandler = { [weak self] p in
            pipe.fileHandleForReading.readabilityHandler = nil
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.activeLauncherProcess = nil
                self.activeVaultName = nil
                self.updateMenuBarTitle()
                self.appendLog("🔒 Vault closed & locked (exit \(p.terminationStatus)).")
            }
        }

        do {
            try proc.run()
            activeLauncherProcess = proc
            // Tuck manager window away after 2s so DeepSeek Harness comes cleanly to front
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) { [weak self] in
                if self?.activeLauncherProcess != nil {
                    self?.window.orderOut(nil)
                }
            }
        } catch {
            activeVaultName = nil
            updateMenuBarTitle()
            showAlert("Launch Failed", error.localizedDescription)
        }
    }

    @objc func lockActiveVault() {
        guard let proc = activeLauncherProcess, proc.isRunning else {
            appendLog("No active vault running.")
            return
        }
        appendLog("🔒 Sending lock & unmount signal...")
        proc.terminate()
    }

    @objc func runPrivacyAudit() {
        auditButton.isEnabled = false
        appendLog("Running live privacy & MCP audit against installed DeepSeek Harness...")
        runNodeTask(args: ["\(repoRoot)/packages/upgrade-audit/src/audit-config.mjs"]) { [weak self] code in
            self?.auditButton.isEnabled = true
            self?.appendLog(code == 0 ? "✅ Privacy audit PASSED." : "❌ Privacy audit FAILED (exit \(code)).")
        }
    }

    @objc func openDashboard() {
        if let url = URL(string: sidecarUrl) {
            NSWorkspace.shared.open(url)
        }
    }

    @objc func showManagerWindow() {
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    @objc func toggleAutoLockFromMenu() {
        let next: NSControl.StateValue = (autoLockMenuItem.state == .on) ? .off : .on
        autoLockMenuItem.state = next
        autoLockCheckbox?.state = next
    }

    @objc func syncAutoLockFromCheckbox() {
        autoLockMenuItem.state = autoLockCheckbox.state
    }

    @objc func quitApp() {
        stopActiveVaultSync()
        NSApp.terminate(nil)
    }

    // MARK: - Sleep & Screen-Lock Observers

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
        guard autoLockMenuItem.state == .on, activeLauncherProcess != nil else { return }
        appendLog("System event (\(note.name.rawValue)) — auto-locking vault...")
        lockActiveVault()
    }

    func stopActiveVaultSync() {
        guard let proc = activeLauncherProcess, proc.isRunning else { return }
        proc.terminate()
        let deadline = Date().addingTimeInterval(5.0)
        while proc.isRunning && Date() < deadline {
            usleep(100_000)
        }
    }

    // MARK: - Subprocess Helpers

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
                DispatchQueue.main.async { self?.appendLog(text, raw: true) }
            }
        }
        proc.terminationHandler = { p in
            pipe.fileHandleForReading.readabilityHandler = nil
            DispatchQueue.main.async { completion(p.terminationStatus) }
        }
        do {
            try proc.run()
        } catch {
            appendLog("Failed to spawn node: \(error.localizedDescription)")
            completion(1)
        }
    }

    func appendLog(_ text: String, raw: Bool = false) {
        let line = raw ? text : "[\(Self.timeStr())] \(text)\n"
        logView.textStorage?.append(NSAttributedString(string: line, attributes: [
            .font: NSFont.monospacedSystemFont(ofSize: 11, weight: .regular),
            .foregroundColor: NSColor.textColor,
        ]))
        logView.scrollToEndOfDocument(nil)
    }

    static func timeStr() -> String {
        let f = DateFormatter()
        f.dateFormat = "HH:mm:ss"
        return f.string(from: Date())
    }

    func showAlert(_ title: String, _ message: String) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = message
        alert.alertStyle = .warning
        alert.runModal()
    }
}

// Support --version flag for automated tests without opening UI
if CommandLine.arguments.contains("--version") {
    print("DSH Vault GUI 0.3.0")
    exit(0)
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = DshVaultAppDelegate()
app.delegate = delegate
app.run()
