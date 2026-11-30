import Cocoa
import WebKit

// MARK: - 日志

enum Diag {
    static let appName = "Caveat"

    static var fileURL: URL {
        let base = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask).first!
        let dir = base.appendingPathComponent("Logs", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("\(appName).log")
    }

    static func log(_ msg: String) {
        NSLog("[%@] %@", appName, msg)
        let stamp = ISO8601DateFormatter().string(from: Date())
        let line = "\(stamp) \(msg)\n"
        let url = fileURL
        if let size = try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? Int, size > 256 * 1024 {
            try? FileManager.default.removeItem(at: url)
        }
        if let data = line.data(using: .utf8) {
            if let handle = try? FileHandle(forWritingTo: url) {
                handle.seekToEndOfFile()
                handle.write(data)
                handle.closeFile()
            } else {
                try? data.write(to: url)
            }
        }
    }
}

// MARK: - 本地存储

enum Store {
    static var dir: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        let dir = base.appendingPathComponent(Diag.appName, isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    static var fileURL: URL { dir.appendingPathComponent("account.json") }

    static func load() -> String? {
        guard let data = try? Data(contentsOf: fileURL) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func save(_ text: String) -> Bool {
        guard let data = text.data(using: .utf8) else { return false }
        do {
            try data.write(to: fileURL, options: .atomic)
            return true
        } catch {
            Diag.log("store save failed: \(error.localizedDescription)")
            return false
        }
    }
}

// MARK: - JS 桥

final class Bridge: NSObject, WKScriptMessageHandler {
    weak var webView: WKWebView?

    private func jsLiteral(_ s: String, id: String) -> String {
        let escaped = id
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
        return "\"\(escaped)\""
    }

    private func respond(id: String, ok: Bool, data: Any? = nil, error: String? = nil) {
        var payload: [String: Any] = ["ok": ok]
        if let data = data { payload["data"] = data }
        if let error = error { payload["error"] = error }
        guard JSONSerialization.isValidJSONObject(payload),
              let json = try? JSONSerialization.data(withJSONObject: payload),
              let str = String(data: json, encoding: .utf8) else {
            Diag.log("bridge respond serialize failed id=\(id)")
            return
        }
        let js = "window.__bridgeResolve(\(jsLiteral(id, id: id)), \(str));"
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    func userContentController(_ userContentController: WKUserContentController,
                              didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let op = body["op"] as? String,
              let id = body["id"] as? String else { return }
        let args = body["args"] as? [String: Any] ?? [:]

        switch op {
        case "quotes":
            let codes = args["codes"] as? [String] ?? []
            guard !codes.isEmpty else { return respond(id: id, ok: true, data: []) }
            Market.shared.fetchQuotes(codes) { result in
                switch result {
                case .success(let rows): self.respond(id: id, ok: true, data: rows)
                case .failure(let err): self.respond(id: id, ok: false, error: err.localizedDescription)
                }
            }

        case "kline":
            let code = args["code"] as? String ?? ""
            let period = args["period"] as? String ?? "day"
            let count = args["count"] as? Int ?? 300
            Market.shared.fetchKline(code: code, period: period, count: count) { result in
                switch result {
                case .success(let rows): self.respond(id: id, ok: true, data: rows)
                case .failure(let err): self.respond(id: id, ok: false, error: err.localizedDescription)
                }
            }

        case "minute":
            let code = args["code"] as? String ?? ""
            Market.shared.fetchMinute(code: code) { result in
                switch result {
                case .success(let obj): self.respond(id: id, ok: true, data: obj)
                case .failure(let err): self.respond(id: id, ok: false, error: err.localizedDescription)
                }
            }

        case "search":
            let kw = args["kw"] as? String ?? ""
            Market.shared.search(kw) { result in
                switch result {
                case .success(let rows): self.respond(id: id, ok: true, data: rows)
                case .failure(let err): self.respond(id: id, ok: false, error: err.localizedDescription)
                }
            }

        case "store.load":
            if let text = Store.load() {
                respond(id: id, ok: true, data: text)
            } else {
                respond(id: id, ok: true, data: NSNull())
            }

        case "store.save":
            let text = args["data"] as? String ?? ""
            respond(id: id, ok: Store.save(text))

        case "log":
            Diag.log("JS \(args["msg"] as? String ?? "")")
            respond(id: id, ok: true)

        default:
            respond(id: id, ok: false, error: "未知操作 \(op)")
        }
    }
}

// MARK: - App

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
    var window: NSWindow!
    var webView: WKWebView!
    let bridge = Bridge()

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSWindow.allowsAutomaticWindowTabbing = false
        Diag.log("launch argv=\(CommandLine.arguments)")

        buildMenu()
        buildWindow()
        loadApp()
        setupSnapshotIfNeeded()
    }

    /// --snapshot <path> [--snapshot-delay 7]：离屏截图自检（不依赖屏幕录制权限）
    private func setupSnapshotIfNeeded() {
        let args = CommandLine.arguments
        guard let idx = args.firstIndex(of: "--snapshot"), idx + 1 < args.count else { return }
        let path = args[idx + 1]
        var delay = 7.0
        if let di = args.firstIndex(of: "--snapshot-delay"), di + 1 < args.count, let d = Double(args[di + 1]) {
            delay = d
        }
        Diag.log("snapshot scheduled in \(delay)s -> \(path)")
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let self = self else { return }
            self.webView.takeSnapshot(with: nil) { image, error in
                if let error = error {
                    Diag.log("snapshot failed: \(error.localizedDescription)")
                    exit(1)
                }
                guard let image = image,
                      let tiff = image.tiffRepresentation,
                      let rep = NSBitmapImageRep(data: tiff),
                      let png = rep.representation(using: .png, properties: [:]) else {
                    Diag.log("snapshot encode failed")
                    exit(1)
                }
                do {
                    try png.write(to: URL(fileURLWithPath: path))
                    Diag.log("snapshot written \(path) \(Int(image.size.width))x\(Int(image.size.height))")
                    print("snapshot ok \(path)")
                    exit(0)
                } catch {
                    Diag.log("snapshot write failed: \(error.localizedDescription)")
                    exit(1)
                }
            }
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    private func buildWindow() {
        let rect = NSRect(x: 0, y: 0, width: 1320, height: 860)
        window = NSWindow(contentRect: rect,
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered,
                          defer: false)
        window.title = "Caveat · 炒股模拟器"
        window.minSize = NSSize(width: 1120, height: 720)
        window.backgroundColor = NSColor(calibratedRed: 0.047, green: 0.055, blue: 0.071, alpha: 1)
        window.setFrameAutosaveName("CaveatMain")
        window.center()

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.userContentController.add(bridge, name: "bridge")
        if #available(macOS 13.3, *) {
            config.preferences.isElementFullscreenEnabled = true
        }

        webView = WKWebView(frame: rect, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.setValue(false, forKey: "drawsBackground")
        webView.allowsMagnification = false
        if #available(macOS 13.3, *) {
            webView.isInspectable = true
        }
        bridge.webView = webView

        window.contentView = webView
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    private func loadApp() {
        guard let webDir = Bundle.main.resourceURL?.appendingPathComponent("web") else {
            Diag.log("web resource dir missing")
            return
        }
        let index = webDir.appendingPathComponent("index.html")
        guard FileManager.default.fileExists(atPath: index.path) else {
            Diag.log("index.html missing at \(index.path)")
            return
        }
        Diag.log("loading \(index.path)")
        webView.loadFileURL(index, allowingReadAccessTo: webDir)
    }

    // MARK: 菜单

    private func buildMenu() {
        let main = NSMenu()

        let appItem = NSMenuItem()
        main.addItem(appItem)
        let appMenu = NSMenu()
        appItem.submenu = appMenu
        appMenu.addItem(withTitle: "关于 Caveat",
                        action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "隐藏 Caveat", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        let hideOthers = appMenu.addItem(withTitle: "隐藏其他", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
        hideOthers.keyEquivalentModifierMask = [.command, .option]
        appMenu.addItem(withTitle: "显示全部", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "退出 Caveat", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

        let editItem = NSMenuItem()
        main.addItem(editItem)
        let editMenu = NSMenu(title: "编辑")
        editItem.submenu = editMenu
        editMenu.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        let redo = editMenu.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "z")
        redo.keyEquivalentModifierMask = [.command, .shift]
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")

        let viewItem = NSMenuItem()
        main.addItem(viewItem)
        let viewMenu = NSMenu(title: "显示")
        viewItem.submenu = viewMenu
        let refresh = viewMenu.addItem(withTitle: "刷新行情", action: #selector(refreshQuotes), keyEquivalent: "r")
        refresh.target = self
        viewMenu.addItem(.separator())
        viewMenu.addItem(withTitle: "重新载入界面", action: #selector(reloadPage), keyEquivalent: "R").target = self
        viewMenu.addItem(.separator())
        viewMenu.addItem(withTitle: "进入全屏幕", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
            .keyEquivalentModifierMask = [.command, .control]

        let winItem = NSMenuItem()
        main.addItem(winItem)
        let winMenu = NSMenu(title: "窗口")
        winItem.submenu = winMenu
        winMenu.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        winMenu.addItem(withTitle: "缩放", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        winMenu.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        NSApp.windowsMenu = winMenu

        NSApp.mainMenu = main
    }

    @objc private func refreshQuotes() {
        webView.evaluateJavaScript("window.__refresh && window.__refresh()", completionHandler: nil)
    }

    @objc private func reloadPage() {
        webView.reload()
    }

    // MARK: 导航

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        Diag.log("didFinish title=\(webView.title ?? "?")")
        webView.evaluateJavaScript("(function(){return 'core=' + (typeof window.SimCore) + ' chart=' + (typeof window.SimChart) + ' bridge=' + (typeof window.__bridgeResolve);})()") { result, error in
            Diag.log("diagnostics \(result ?? "nil") \(error?.localizedDescription ?? "")")
        }
        // --eval <js>：供自动化验证（切换周期、下单、截图前准备）
        let args = CommandLine.arguments
        if let idx = args.firstIndex(of: "--eval"), idx + 1 < args.count {
            let js = args[idx + 1]
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) {
                webView.evaluateJavaScript(js) { result, error in
                    Diag.log("eval result=\(result ?? "nil") error=\(error?.localizedDescription ?? "")")
                }
            }
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        Diag.log("didFail \(error.localizedDescription)")
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        Diag.log("didFailProvisional \(error.localizedDescription)")
    }

    // MARK: 网页弹窗

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = "Caveat"
        alert.informativeText = message
        alert.addButton(withTitle: "好")
        alert.beginSheetModal(for: window) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = "Caveat"
        alert.informativeText = message
        alert.addButton(withTitle: "确定")
        alert.addButton(withTitle: "取消")
        alert.beginSheetModal(for: window) { resp in
            completionHandler(resp == .alertFirstButtonReturn)
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
                 defaultText: String?, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (String?) -> Void) {
        completionHandler(defaultText)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url {
            NSWorkspace.shared.open(url)
        }
        return nil
    }
}

// MARK: - 命令行自检

func runFetchTest() {
    let sem = DispatchSemaphore(value: 0)
    var failed = false

    Market.shared.fetchQuotes(["sh600519", "sz000858"]) { r in
        switch r {
        case .success(let rows):
            for q in rows {
                let name = q["name"] as? String ?? "?"
                print("quote \(q["code"] ?? "?") \(name) price=\(q["price"] ?? 0) pct=\(q["changePct"] ?? 0) ts=\(q["time"] ?? "")")
            }
            if rows.isEmpty { failed = true }
        case .failure(let e):
            print("quotes FAILED \(e.localizedDescription)")
            failed = true
        }
        sem.signal()
    }
    sem.wait()

    let sem2 = DispatchSemaphore(value: 0)
    Market.shared.fetchKline(code: "sh600519", period: "day", count: 10) { r in
        switch r {
        case .success(let rows):
            print("kline bars=\(rows.count) last=\(rows.last?["t"] ?? "?") close=\(rows.last?["c"] ?? 0)")
            if rows.count < 5 { failed = true }
        case .failure(let e):
            print("kline FAILED \(e.localizedDescription)")
            failed = true
        }
        sem2.signal()
    }
    sem2.wait()

    let sem3 = DispatchSemaphore(value: 0)
    Market.shared.fetchMinute(code: "sh600519") { r in
        switch r {
        case .success(let obj):
            let pts = obj["points"] as? [[String: Any]] ?? []
            print("minute points=\(pts.count) prevClose=\(obj["prevClose"] ?? 0)")
            if pts.count < 10 { failed = true }
        case .failure(let e):
            print("minute FAILED \(e.localizedDescription)")
            failed = true
        }
        sem3.signal()
    }
    sem3.wait()

    let sem4 = DispatchSemaphore(value: 0)
    Market.shared.search("茅台") { r in
        switch r {
        case .success(let rows):
            print("search rows=\(rows.count) first=\(rows.first?["code"] ?? "?") \(rows.first?["name"] ?? "?")")
            if rows.isEmpty { failed = true }
        case .failure(let e):
            print("search FAILED \(e.localizedDescription)")
            failed = true
        }
        sem4.signal()
    }
    sem4.wait()

    print("store path=\(Store.fileURL.path) exists=\(FileManager.default.fileExists(atPath: Store.fileURL.path))")
    print(failed ? "FETCH TEST FAILED" : "FETCH TEST PASS")
    exit(failed ? 1 : 0)
}

if CommandLine.arguments.contains("--fetch-test") {
    runFetchTest()
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = AppDelegate()
app.delegate = delegate
app.run()
