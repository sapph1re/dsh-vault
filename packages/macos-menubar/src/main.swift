import AppKit
import Foundation
import Darwin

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
            print("dsh-vault-menubar 0.2.0")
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
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let btn = statusItem.button {
            btn.title = "🔓 \(config.vaultName)"
            btn.toolTip = "dsh-vault active — click to open dashboard or lock vault"
        }

        let menu = NSMenu()

        let header = NSMenuItem(title: "Vault Unlocked: \(config.vaultName)", action: nil, keyEquivalent: "")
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

        let lockNow = NSMenuItem(title: "🔒 Lock & Unmount Vault Now", action: #selector(lockVaultNow), keyEquivalent: "l")
        lockNow.target = self
        menu.addItem(lockNow)

        statusItem.menu = menu

        // Observe macOS Sleep & Screen Lock notifications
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

        // Watch launcher PID so the menubar icon exits cleanly when dsh-vault closes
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
            btn.title = "🔒 Locking..."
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
