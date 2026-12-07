import Cocoa
import UniformTypeIdentifiers
import UserNotifications
import WebKit

private let managerWorkTest = Bundle.main.bundleIdentifier == "local.clawchat.manager-work-test"
private let agentLab = Bundle.main.bundleIdentifier == "local.clawchat.agent-lab"
private let workbenchTest = agentLab || managerWorkTest || Bundle.main.bundleIdentifier == "local.clawchat.workbench-test"
private var appName: String {
    if agentLab { return L("ClawChat Agent 隔离版", "ClawChat Agent Lab") }
    if managerWorkTest { return L("ClawChat 总管测试版", "ClawChat Manager Test") }
    return workbenchTest ? L("ClawChat 测试版", "ClawChat Test") : "ClawChat"
}

// ClawChat 的原生外壳：启动本地服务（server.js），用 WKWebView 打开界面。
// 关闭窗口不退出（两位可以继续在后台干活），⌘Q 退出时一并停掉服务。

// 盖在网页上面的一层：只在网页报告的「可拖动区域」里接住鼠标，用来拖动和双击缩放窗口，其他地方透传给网页
final class DragView: NSView {
    var drag: [NSRect] = []
    var nodrag: [NSRect] = []
    override var isFlipped: Bool { true }

    override func hitTest(_ point: NSPoint) -> NSView? {
        let p = convert(point, from: superview)
        guard drag.contains(where: { $0.contains(p) }), !nodrag.contains(where: { $0.contains(p) }) else { return nil }
        return self
    }

    override func mouseDown(with event: NSEvent) {
        if event.clickCount == 2 {
            window?.performZoom(nil)
        } else {
            window?.performDrag(with: event)
        }
    }
}

final class ChatWindow: NSWindow {
    var beforeMiniaturize: ((@escaping () -> Void) -> Void)?
    private(set) var preparingToMiniaturize = false

    override func miniaturize(_ sender: Any?) {
        guard !preparingToMiniaturize else { return }
        guard isVisible, !isMiniaturized, !styleMask.contains(.fullScreen), let beforeMiniaturize else {
            super.miniaturize(sender)
            return
        }
        preparingToMiniaturize = true
        beforeMiniaturize { [weak self] in self?.completeMiniaturize(sender) }
    }

    private func completeMiniaturize(_ sender: Any?) {
        preparingToMiniaturize = false
        super.miniaturize(sender)
    }
}

// WKWebView 的 File 会隐去绝对路径。只在用户亲自选取或拖入时，将这次选择交给本机服务。
final class ChatWebView: WKWebView {
    let selectionDir = FileManager.default.temporaryDirectory.appendingPathComponent("cc-videos-" + UUID().uuidString, isDirectory: true)

    func recordSelection(_ urls: [URL]) {
        guard url?.host == "127.0.0.1" else { return }
        let file = selectionDir.appendingPathComponent("selection.json")
        let paths = urls.prefix(20).filter(\.isFileURL).map(\.path)
        let nonce = UUID().uuidString
        do {
            try FileManager.default.createDirectory(at: selectionDir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            let data = try JSONSerialization.data(withJSONObject: ["nonce": nonce, "paths": paths])
            try data.write(to: file, options: .atomic)
            DispatchQueue.main.asyncAfter(deadline: .now() + 60) {
                if (try? Data(contentsOf: file)) == data { try? FileManager.default.removeItem(at: file) }
            }
        } catch { try? FileManager.default.removeItem(at: file) }
    }

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        let urls = sender.draggingPasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
        recordSelection(urls)
        let accepted = super.performDragOperation(sender)
        if !accepted { recordSelection([]) }
        return accepted
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandler, UNUserNotificationCenterDelegate {
    var window: ChatWindow!
    var webView: ChatWebView!
    let dragView = DragView()
    var server: Process?
    let port = agentLab ? 17546 : managerWorkTest ? 17427 : workbenchTest ? 17317 : (Int(ProcessInfo.processInfo.environment["CLAWCHAT_PORT"] ?? "") ?? 7317)
    var baseURL: URL { URL(string: "http://127.0.0.1:\(port)/")! }
    let bundledBuild = Bundle.main.object(forInfoDictionaryKey: "ClawChatBundledBuild") as? String
    let dataURL: URL = {
        let home = FileManager.default.homeDirectoryForCurrentUser
        if agentLab { return home.appendingPathComponent(".clawchat-agent-lab-1206") }
        if managerWorkTest { return home.appendingPathComponent(".clawchat-manager-work-test") }
        if workbenchTest { return home.appendingPathComponent(".clawchat-workbench-test") }
        return ProcessInfo.processInfo.environment["CLAWCHAT_HOME"].flatMap { $0.isEmpty ? nil : URL(fileURLWithPath: $0) }
            ?? home.appendingPathComponent(".clawchat")
    }()
    var logURL: URL { dataURL.appendingPathComponent("server.log") }
    var rootURL: URL? {
        if bundledBuild != nil { return Bundle.main.resourceURL?.appendingPathComponent("Backend") }
        return (Bundle.main.object(forInfoDictionaryKey: "ClawChatRoot") as? String).map { URL(fileURLWithPath: $0) }
    }
    private var quitting = false
    private var minimizingWindow = false
    enum ServiceHealth { case offline, ready, occupied }

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupMenu()
        UNUserNotificationCenter.current().delegate = self
        let config = WKWebViewConfiguration()
        config.userContentController.add(self, name: "clawchat")
        webView = ChatWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.setValue(false, forKey: "drawsBackground")

        window = ChatWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1120, height: 760),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered, defer: false)
        window.title = appName
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.minSize = NSSize(width: 760, height: 520)
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.beforeMiniaturize = { [weak self] done in
            if let self { self.prepareToMiniaturize(done) } else { done() }
        }

        // 底层是系统的侧栏毛玻璃，网页背景透明，侧栏透出毛玻璃，聊天区自己画不透明背景
        let container = NSView()
        let vibrancy = NSVisualEffectView()
        vibrancy.material = .sidebar
        vibrancy.blendingMode = .behindWindow
        vibrancy.state = .followsWindowActiveState
        for v in [vibrancy, webView!, dragView] as [NSView] {
            v.autoresizingMask = [.width, .height]
            container.addSubview(v)
        }
        window.contentView = container
        for v in container.subviews { v.frame = container.bounds }
        applyTheme(UserDefaults.standard.string(forKey: "theme") ?? "system")
        window.center()
        window.setFrameAutosaveName("ClawChatMainWindow")
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        webView.loadHTMLString(splashPage(), baseURL: nil)
        connectServer()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    // 图层移除后先给 WebKit 一次提交画面的机会，再进入 Dock 动画。
    private func prepareToMiniaturize(_ completion: @escaping () -> Void) {
        var finished = false
        let finish = {
            guard !finished else { return }
            finished = true
            completion()
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.12, execute: finish)
        webView.callAsyncJavaScript("""
            const root = document.documentElement;
            if (!root) return false;
            const needsPaint = document.querySelector('#chat-gradient > *, #chat-background[data-renderer], .chat-companion canvas');
            root.setAttribute('data-window-hidden', '');
            if (!needsPaint || document.hidden) return false;
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            return true;
            """, in: nil, in: .page) { _ in finish() }
    }

    // 最小化、隐藏和完全遮挡时，让网页立即回收动效画布。
    private func publishCanvasVisibility() {
        let hidden = window.preparingToMiniaturize || minimizingWindow || NSApp.isHidden || !window.isVisible || window.isMiniaturized || !window.occlusionState.contains(.visible)
        webView.evaluateJavaScript("document.documentElement?.toggleAttribute('data-window-hidden', \(hidden))")
    }

    func windowDidChangeOcclusionState(_ notification: Notification) { publishCanvasVisibility() }
    func windowWillMiniaturize(_ notification: Notification) {
        minimizingWindow = true
        publishCanvasVisibility()
    }
    func windowDidMiniaturize(_ notification: Notification) { publishCanvasVisibility() }
    func windowDidDeminiaturize(_ notification: Notification) {
        minimizingWindow = false
        publishCanvasVisibility()
    }
    func applicationDidHide(_ notification: Notification) { publishCanvasVisibility() }
    func applicationDidUnhide(_ notification: Notification) { publishCanvasVisibility() }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { publishCanvasVisibility() }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        window.makeKeyAndOrderFront(nil)
        return true
    }

    // MARK: 系统通知（ClawChat 不在前台时，AI 回了话由网页叫这里发；第一次会请求通知权限）

    func notify(title: String, text: String, key: String) {
        let center = UNUserNotificationCenter.current()
        center.requestAuthorization(options: [.alert, .sound]) { granted, _ in
            guard granted else { return }
            let content = UNMutableNotificationContent()
            content.title = title
            content.body = text
            content.sound = .default
            content.threadIdentifier = key
            content.userInfo = ["key": key]
            // 同一个会话只留最新一条，免得接力时一连串弹出来
            center.add(UNNotificationRequest(identifier: "clawchat-\(key)", content: content, trigger: nil))
        }
    }

    // 点通知：回到 ClawChat，打开那个会话
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
        let key = response.notification.request.content.userInfo["key"] as? String ?? ""
        DispatchQueue.main.async {
            NSApp.activate(ignoringOtherApps: true)
            self.window.makeKeyAndOrderFront(nil)
            if let data = try? JSONSerialization.data(withJSONObject: [key]), let json = String(data: data, encoding: .utf8) {
                self.webView.evaluateJavaScript("window.__clawchatOpenConv && window.__clawchatOpenConv(...\(json))")
            }
        }
        completionHandler()
    }

    // ClawChat 在前台时也照样显示（网页只在不在前台时才会发）
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound])
    }

    func applicationWillTerminate(_ notification: Notification) {
        quitting = true
        if let dir = webView?.selectionDir { try? FileManager.default.removeItem(at: dir) }
        if let p = server, p.isRunning {
            p.terminate()
            p.waitUntilExit()
        }
    }

    // 浅色 / 深色 / 跟随系统：窗口外观决定毛玻璃、红绿灯和系统控件的颜色
    func applyTheme(_ value: String) {
        switch value {
        case "light": window.appearance = NSAppearance(named: .aqua)
        case "dark": window.appearance = NSAppearance(named: .darkAqua)
        default: window.appearance = nil
        }
    }

    // MARK: 本地服务

    func loadApp() {
        webView.load(URLRequest(url: baseURL))
    }

    func checkHealth(_ done: @escaping (ServiceHealth) -> Void) {
        var req = URLRequest(url: baseURL.appendingPathComponent("api/health"))
        req.timeoutInterval = 1.5
        let expected = bundledBuild
        URLSession.shared.dataTask(with: req) { data, resp, _ in
            let status: ServiceHealth
            if let response = resp as? HTTPURLResponse {
                if let expected {
                    let body = data.flatMap { (try? JSONSerialization.jsonObject(with: $0)) as? [String: Any] }
                    status = response.statusCode == 200 && body?["bundledBuild"] as? String == expected ? .ready : .occupied
                } else {
                    status = response.statusCode == 200 ? .ready : .offline
                }
            } else {
                status = .offline
            }
            DispatchQueue.main.async { done(status) }
        }.resume()
    }

    func connectServer() {
        checkHealth { status in
            guard !self.quitting else { return }
            switch status {
            case .ready: self.loadApp()
            case .occupied: self.showOccupiedPort()
            case .offline:
                if self.server?.isRunning == true || self.launchServer() { self.waitForServer(attempts: 160) }
            }
        }
    }

    func showOccupiedPort() {
        if workbenchTest {
            webView.loadHTMLString(statusPage(L("测试版端口 \(port) 已被占用。请退出占用该端口的测试实例后再打开。", "Test port \(port) is in use. Quit the test instance using it and reopen the app.")), baseURL: nil)
            return
        }
        webView.loadHTMLString(statusPage(L("端口 \(port) 上还在运行其他服务。请先退出旧版 ClawChat，再重新打开应用。",
                                            "Port \(port) is already in use. Quit the previous ClawChat and reopen the app.")), baseURL: nil)
    }

    func launchServer() -> Bool {
        let node: URL?
        if bundledBuild != nil {
            node = Bundle.main.executableURL?.deletingLastPathComponent().appendingPathComponent("node")
        } else {
            node = (Bundle.main.object(forInfoDictionaryKey: "ClawChatNode") as? String).map { URL(fileURLWithPath: $0) }
        }
        guard let node, let root = rootURL else {
            webView.loadHTMLString(statusPage(L("应用配置不完整，请在项目目录重新运行 npm run app", "The app isn’t set up completely. Run npm run app again in the project folder.")), baseURL: nil)
            return false
        }
        let entry = root.appendingPathComponent("server.js").path
        guard FileManager.default.fileExists(atPath: entry) else {
            webView.loadHTMLString(statusPage(L("找不到 \(entry)，请重新安装 ClawChat。", "Can’t find \(entry). Reinstall ClawChat.")), baseURL: nil)
            return false
        }
        let p = Process()
        p.executableURL = node
        p.arguments = [entry]
        p.currentDirectoryURL = root
        var env = ProcessInfo.processInfo.environment
        if workbenchTest {
            env["CLAWCHAT_HOME"] = dataURL.path
            env["CLAWCHAT_PROJECTS"] = dataURL.appendingPathComponent("projects").path
        }
        env["CLAWCHAT_PORT"] = String(port)
        env["CLAWCHAT_VIDEO_SELECTION"] = webView.selectionDir.path
        if agentLab { env["CLAWCHAT_CODEX_DESKTOP_INDEX"] = "0" }
        env["CLAWCHAT_APP"] = "1" // 告诉服务它在应用里运行：在线升级后由脚本重新打包并重开应用
        if let bundledBuild {
            env["CLAWCHAT_BUNDLED_BUILD"] = bundledBuild
            env["CLAWCHAT_MAC_BUNDLE"] = Bundle.main.bundleURL.path
            env["CLAWCHAT_MAC_PID"] = String(ProcessInfo.processInfo.processIdentifier)
            env["PATH"] = node.deletingLastPathComponent().path + ":" + (env["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin")
            p.terminationHandler = { [weak self] child in
                guard child.terminationReason == .exit, [75, 76].contains(child.terminationStatus) else { return }
                DispatchQueue.main.async {
                    guard let self, !self.quitting, self.server === child else { return }
                    self.server = nil
                    if child.terminationStatus == 76 { NSApp.terminate(nil) }
                    else { self.connectServer() }
                }
            }
        }
        p.environment = env
        try? FileManager.default.createDirectory(at: logURL.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        if !FileManager.default.fileExists(atPath: logURL.path) {
            FileManager.default.createFile(atPath: logURL.path, contents: nil)
        }
        if let fh = try? FileHandle(forWritingTo: logURL) {
            fh.seekToEndOfFile()
            p.standardOutput = fh
            p.standardError = fh
        }
        do {
            try p.run()
            server = p
            return true
        } catch {
            webView.loadHTMLString(statusPage(L("启动本地服务失败：\(error.localizedDescription)", "Couldn’t start the local server: \(error.localizedDescription)")), baseURL: nil)
            return false
        }
    }

    func waitForServer(attempts: Int) {
        checkHealth { status in
            if status == .ready {
                self.loadApp()
            } else if status == .occupied {
                self.showOccupiedPort()
            } else if attempts > 0, self.server?.isRunning ?? false {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { self.waitForServer(attempts: attempts - 1) }
            } else {
                self.webView.loadHTMLString(self.statusPage(L("本地服务没有启动成功，日志在 \(self.logURL.path)", "The local server didn’t start. The log is at \(self.logURL.path)")), baseURL: nil)
            }
        }
    }

    // 启动时的加载画面：窗口中间放 ClawChat 的图标，一道光一遍遍扫过、轻轻呼吸（和 ChatGPT 打开时一样），
    // 服务起来后换成界面（网页那边接着显示同样的画面，等数据加载好再淡出）。样式和 public/style.css 的 .boot-icon 一样
    func splashPage() -> String {
        guard let root = rootURL,
              let data = FileManager.default.contents(atPath: root.appendingPathComponent("public/favicon.png").path) else {
            return statusPage(L("正在启动…", "Starting…"), starting: true)
        }
        let css = """
        html, body { margin: 0; height: 100%; background: transparent; }
        body { display: grid; place-items: center; }
        .hint { position: absolute; left: 0; right: 0; top: calc(50% + 54px); text-align: center; font: 13px -apple-system, 'PingFang SC', sans-serif; color: #51627a; opacity: 0; animation: hint-in 0.4s ease 4s forwards; }
        @media (prefers-color-scheme: dark) { .hint { color: #adadbd; } }
        @keyframes hint-in { to { opacity: 1; } }
        .boot-icon { width: 72px; height: 72px; border-radius: 17px; background: center / cover no-repeat; position: relative; overflow: hidden; box-shadow: 0 8px 28px rgba(0, 0, 0, 0.22); animation: boot-breathe 2s ease-in-out infinite; }
        .boot-icon::after { content: ""; position: absolute; inset: 0; background: linear-gradient(115deg, transparent 38%, rgba(255, 255, 255, 0.5) 50%, transparent 62%) 0 0 / 300% 100%; animation: boot-sheen 1.6s cubic-bezier(0.4, 0, 0.2, 1) infinite; }
        @keyframes boot-sheen { from { background-position: 100% 0; } to { background-position: 0 0; } }
        @keyframes boot-breathe { 0%, 100% { opacity: 0.82; transform: scale(0.985); } 50% { opacity: 1; transform: scale(1); } }
        @media (prefers-reduced-motion: reduce) { .boot-icon, .boot-icon::after { animation: none; } }
        """
        // 服务一般一两秒就起来；过了四秒还在等，图标下面补一句「正在启动…」，免得以为卡住了。
        // 这句单独定位、不占布局：图标从头到尾都在正中，换成网页的加载画面时不会跳
        let hint = L("正在启动…", "Starting…")
        return "<html><head><style>\(css)</style></head><body><div class=\"boot-icon\" style=\"background-image:url(data:image/png;base64,\(data.base64EncodedString()))\"></div><div class=\"hint\">\(hint)</div></body></html>"
    }

    func statusPage(_ text: String, starting: Bool = false) -> String {
        let safe = text.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
        let title = L("ClawChat 没能启动", "ClawChat couldn’t start")
        let heading = starting ? "" : "<h1>\(title)</h1>"
        return """
        <!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
        <style>
        :root { color-scheme: light dark; --text:#1d2738; --muted:#51627a; --surface:rgba(244,247,251,.82); --line:rgba(83,108,151,.25); }
        @media (prefers-color-scheme: dark) { :root { --text:#eeeef6; --muted:#adadbd; --surface:rgba(24,24,34,.86); --line:rgba(192,197,249,.22); } }
        body { box-sizing:border-box; margin:0; min-height:100vh; display:grid; place-items:center; padding:24px; font:13px/1.55 -apple-system,'PingFang SC',sans-serif; color:var(--muted); background:transparent; }
        main { box-sizing:border-box; width:min(100%, 394px); padding:16px 20px; border:.5px solid var(--line); border-radius:12px; background:var(--surface); overflow-wrap:anywhere; }
        h1 { margin:0 0 8px; font-size:17px; font-weight:600; color:var(--text); }
        p { margin:0; }
        </style><main>\(heading)<p>\(safe)</p></main>
        """
    }

    // MARK: 和网页通信

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        switch type {
        case "badge":
            let n = body["count"] as? Int ?? 0
            NSApp.dockTile.badgeLabel = n > 0 ? String(n) : nil
        case "attention":
            NSApp.requestUserAttention(.informationalRequest)
        case "notify":
            notify(title: body["title"] as? String ?? "ClawChat", text: body["body"] as? String ?? "", key: body["key"] as? String ?? "")
        case "lang":
            let value = body["value"] as? String ?? ""
            if value != UserDefaults.standard.string(forKey: "lang") {
                UserDefaults.standard.set(value, forKey: "lang")
                setupMenu() // 菜单栏跟着界面换语言
            }
        case "theme":
            let value = body["value"] as? String ?? "system"
            UserDefaults.standard.set(value, forKey: "theme")
            applyTheme(value)
        case "dragRegions":
            func rects(_ key: String) -> [NSRect] {
                (body[key] as? [[Double]] ?? []).compactMap { r in r.count == 4 ? NSRect(x: r[0], y: r[1], width: r[2], height: r[3]) : nil }
            }
            dragView.drag = rects("drag")
            dragView.nodrag = rects("nodrag")
        case "pickFolder":
            let id = body["id"] as? String ?? ""
            let multiple = body["multiple"] as? Bool ?? false
            let panel = NSOpenPanel()
            panel.canChooseDirectories = true
            panel.canChooseFiles = false
            panel.canCreateDirectories = true
            panel.allowsMultipleSelection = multiple
            panel.prompt = L("选择", "Choose")
            panel.message = L("选择项目文件夹", "Choose a project folder")
            panel.beginSheetModal(for: window) { resp in
                let path = resp == .OK ? panel.url?.path : nil
                let selection: Any = multiple ? (resp == .OK ? panel.urls.map(\.path) : []) as Any : (path as Any? ?? NSNull())
                let args: [Any] = [id, selection]
                if let data = try? JSONSerialization.data(withJSONObject: args), let json = String(data: data, encoding: .utf8) {
                    self.webView.evaluateJavaScript("window.__clawchatPicked(...\(json))")
                }
            }
        default:
            break
        }
    }

    // MARK: 导航：外部链接用默认浏览器打开

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let url = navigationAction.request.url, let scheme = url.scheme, ["http", "https", "mailto"].contains(scheme),
           !(url.host == "127.0.0.1" && url.port == port) {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        if let url = navigationAction.request.url, url.host == "127.0.0.1", url.port == port,
           navigationAction.navigationType == .linkActivated,
           (url.path.hasPrefix("/api/rooms/") && url.path.contains("/attachments/") || url.path.hasPrefix("/api/manager-bot/attachments/")) {
            decisionHandler(.download)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.beginSheetModal(for: window) { resp in completionHandler(resp == .OK ? panel.url : nil) }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url { NSWorkspace.shared.open(url) }
        return nil
    }

    // 聊天可多选附件；单选的收纳组头像仍用图片面板。
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        if !parameters.allowsMultipleSelection { panel.allowedContentTypes = [.image] }
        panel.prompt = L("发送", "Send")
        panel.beginSheetModal(for: window) { resp in
            if parameters.allowsMultipleSelection { self.webView.recordSelection(resp == .OK ? panel.urls : []) }
            completionHandler(resp == .OK ? panel.urls : nil)
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.runModal()
        completionHandler()
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: L("确定", "OK"))
        alert.addButton(withTitle: L("取消", "Cancel"))
        completionHandler(alert.runModal() == .alertFirstButtonReturn)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { reloadPage(nil) }

    // MARK: 菜单（没有「编辑」菜单的话，⌘C / ⌘V 在网页里不生效）

    @objc func reloadPage(_ sender: Any?) {
        if bundledBuild != nil { connectServer() } else { loadApp() }
    }

    @objc func openSettings(_ sender: Any?) {
        window.makeKeyAndOrderFront(nil)
        webView.evaluateJavaScript("window.__clawchatOpenSettings && window.__clawchatOpenSettings()")
    }

    @objc func checkForUpdates(_ sender: Any?) {
        window.makeKeyAndOrderFront(nil)
        webView.evaluateJavaScript("window.__clawchatOpenSettings && window.__clawchatOpenSettings('update')")
    }

    @objc func connectDesktopWorkspaces(_ sender: Any?) {
        window.makeKeyAndOrderFront(nil)
        webView.evaluateJavaScript("void window.__clawchatConnectDesktopWorkspaces?.()")
    }

    func setupMenu() {
        let main = NSMenu()

        let appItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: L("关于 \(appName)", "About \(appName)"), action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        if !workbenchTest {
            let update = NSMenuItem(title: L("检查更新…", "Check for Updates…"), action: #selector(checkForUpdates(_:)), keyEquivalent: "")
            update.target = self
            appMenu.addItem(update)
        }
        appMenu.addItem(.separator())
        let settings = NSMenuItem(title: L("设置…", "Settings…"), action: #selector(openSettings(_:)), keyEquivalent: ",")
        settings.target = self
        appMenu.addItem(settings)
        if bundledBuild != nil && !agentLab {
            let desktops = NSMenuItem(title: L("连接桌面工作区…", "Connect Desktop Workspaces…"), action: #selector(connectDesktopWorkspaces(_:)), keyEquivalent: "")
            desktops.target = self
            appMenu.addItem(desktops)
        }
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: L("隐藏 \(appName)", "Hide \(appName)"), action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: L("退出 \(appName)", "Quit \(appName)"), action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        main.addItem(appItem)

        let editItem = NSMenuItem()
        let edit = NSMenu(title: L("编辑", "Edit"))
        edit.addItem(withTitle: L("撤销", "Undo"), action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: L("重做", "Redo"), action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(.separator())
        edit.addItem(withTitle: L("剪切", "Cut"), action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: L("拷贝", "Copy"), action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: L("粘贴", "Paste"), action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: L("全选", "Select All"), action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = edit
        main.addItem(editItem)

        let viewItem = NSMenuItem()
        let view = NSMenu(title: L("显示", "View"))
        let reload = NSMenuItem(title: L("重新载入", "Reload"), action: #selector(reloadPage(_:)), keyEquivalent: "r")
        reload.target = self
        view.addItem(reload)
        viewItem.submenu = view
        main.addItem(viewItem)

        let windowItem = NSMenuItem()
        let win = NSMenu(title: L("窗口", "Window"))
        win.addItem(withTitle: L("最小化", "Minimize"), action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        win.addItem(withTitle: L("关闭窗口", "Close Window"), action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        windowItem.submenu = win
        main.addItem(windowItem)

        NSApp.mainMenu = main
        NSApp.windowsMenu = win
    }
}

// 界面语言：网页告诉外壳的（设置里选的或跟随系统），还没收到就看系统首选语言
func L(_ zh: String, _ en: String) -> String {
    let lang = UserDefaults.standard.string(forKey: "lang") ?? ((Locale.preferredLanguages.first ?? "").hasPrefix("zh") ? "zh" : "en")
    return lang == "en" ? en : zh
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
