import AppKit
import Foundation
import Darwin

// MARK: - Notch-Friendly Single-Icon Vector Menu Bar Logo (18x18pt template)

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

struct MenubarArgs {
    var launcherPid: pid_t = 0
    var vaultName: String = "dsh-vault"
    var sidecarUrl: String = "http://127.0.0.1:43118"
    var lockOnSleep: Bool = true
}

func parseArgs() -> MenubarArgs {
    var out = MenubarArgs()
    let args = Array(CommandLine.arguments.dropFirst())
    var i = 0
    while i < args.count {
        let a = args[i]
        if a == "--launcher-pid", i + 1 < args.count, let p = Int32(args[i + 1]) {
            out.launcherPid = p; i += 2
        } else if a == "--vault-name", i + 1 < args.count {
            out.vaultName = args[i + 1]; i += 2
        } else if a == "--sidecar-url", i + 1 < args.count {
            out.sidecarUrl = args[i + 1]; i += 2
        } else if a == "--no-lock-on-sleep" {
            out.lockOnSleep = false; i += 1
        } else if a == "--version" {
            print("dsh-vault-menubar 0.3.0")
            exit(0)
        } else {
            i += 1
        }
    }
    return out
}

final class VaultMenubarDelegate: NSObject, NSApplicationDelegate {
    let config: MenubarArgs
    var statusItem: NSStatusItem!
    var autoLockItem: NSMenuItem!
    var autoLockEnabled: Bool
    var parentCheckTimer: Timer?
    var lockTriggered = false

    init(config: MenubarArgs) {
        self.config = config
        self.autoLockEnabled = config.lockOnSleep
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let btn = statusItem.button {
            btn.title = ""
            btn.image = makeVaultMenubarIcon(unlocked: true)
            btn.imagePosition = .imageOnly
            btn.toolTip = "DSH Vault — Unlocked: \(config.vaultName)"
        }

        let menu = NSMenu()
        let header = NSMenuItem(title: "DSH Vault · Unlocked (\(config.vaultName))", action: nil, keyEquivalent: "")
        header.isEnabled = false
        menu.addItem(header)
        menu.addItem(NSMenuItem.separator())

        let openDash = NSMenuItem(title: "Open Sidecar Dashboard", action: #selector(openDashboard), keyEquivalent: "d")
        openDash.target = self
        menu.addItem(openDash)

        autoLockItem = NSMenuItem(title: "Auto-Lock on Sleep / Screen Lock", action: #selector(toggleAutoLock), keyEquivalent: "")
        autoLockItem.target = self
        autoLockItem.state = autoLockEnabled ? .on : .off
        menu.addItem(autoLockItem)

        menu.addItem(NSMenuItem.separator())

        let lockNow = NSMenuItem(title: "Lock & Unmount Vault Now", action: #selector(lockVaultNow), keyEquivalent: "l")
        lockNow.target = self
        menu.addItem(lockNow)

        statusItem.menu = menu

        NSWorkspace.shared.notificationCenter.addObserver(
            self,
            selector: #selector(handleSystemSleepOrLock(_:)),
            name: NSWorkspace.willSleepNotification,
            object: nil
        )
        DistributedNotificationCenter.default().addObserver(
            self,
            selector: #selector(handleSystemSleepOrLock(_:)),
            name: NSNotification.Name("com.apple.screenIsLocked"),
            object: nil
        )

        if config.launcherPid > 0 {
            parentCheckTimer = Timer.scheduledTimer(withTimeInterval: 2.0, repeats: true) { [weak self] _ in
                guard let self = self else { return }
                if kill(self.config.launcherPid, 0) != 0 && errno == ESRCH {
                    NSApp.terminate(nil)
                }
            }
        }
    }

    @objc func openDashboard() {
        if let url = URL(string: config.sidecarUrl) {
            NSWorkspace.shared.open(url)
        }
    }

    @objc func toggleAutoLock() {
        autoLockEnabled.toggle()
        autoLockItem.state = autoLockEnabled ? .on : .off
    }

    @objc func handleSystemSleepOrLock(_ note: Notification) {
        guard autoLockEnabled else { return }
        triggerLock(reason: note.name.rawValue)
    }

    @objc func lockVaultNow() {
        triggerLock(reason: "menubar-user-click")
    }

    func triggerLock(reason: String) {
        if lockTriggered { return }
        lockTriggered = true
        if let btn = statusItem.button {
            btn.image = makeVaultMenubarIcon(unlocked: false)
            btn.toolTip = "DSH Vault — Locking..."
        }
        fputs("[dsh-vault-menubar] Triggering vault lock (\(reason))\n", stderr)
        if config.launcherPid > 0 {
            _ = kill(config.launcherPid, SIGTERM)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) {
            NSApp.terminate(nil)
        }
    }
}

let args = parseArgs()
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = VaultMenubarDelegate(config: args)
app.delegate = delegate
app.run()
