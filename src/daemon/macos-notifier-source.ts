export const TOKENMOVE_NOTIFIER_BUNDLE_ID = "dev.tokenmove.notifier";
export const TOKENMOVE_NOTIFIER_APP_NAME = "TokenMoveNotifier";

export function buildMacOsNotifierInfoPlist(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleExecutable</key>
  <string>${TOKENMOVE_NOTIFIER_APP_NAME}</string>
  <key>CFBundleIdentifier</key>
  <string>${TOKENMOVE_NOTIFIER_BUNDLE_ID}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>${TOKENMOVE_NOTIFIER_APP_NAME}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>0.1.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
</dict>
</plist>
`;
}

export const TOKENMOVE_NOTIFIER_SWIFT_SOURCE = String.raw`import AppKit
import Foundation
import UserNotifications

final class NoRedirectDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

final class NotifierAppDelegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    private static let categoryId = "TOKENMOVE_DUE"
    private static let moveActionId = "MOVE_NOW"
    private static let snoozeActionId = "SNOOZE_30M"

    private let noRedirectDelegate = NoRedirectDelegate()
    private lazy var snoozeSession = URLSession(
        configuration: .ephemeral,
        delegate: noRedirectDelegate,
        delegateQueue: nil
    )

    private var handledAction = false
    private var postedNotification = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)

        let center = UNUserNotificationCenter.current()
        center.delegate = self

        let args = parseArgs(Array(CommandLine.arguments.dropFirst()))
        let snoozeMinutes = parseSnoozeMinutes(args["snooze-minutes"])
        registerCategory(center: center, snoozeMinutes: snoozeMinutes)
        let statusFile = args["status-file"]

        if args["authorize"] != nil {
            requestAuthorizationMode(center: center, statusFile: statusFile)
            DispatchQueue.main.asyncAfter(deadline: .now() + 30.0) {
                NSApp.terminate(nil)
            }
        } else if args["notify"] != nil {
            deliverNotification(center: center, args: args, statusFile: statusFile)
            DispatchQueue.main.asyncAfter(deadline: .now() + 30.0) {
                if !self.handledAction {
                    NSApp.terminate(nil)
                }
            }
        } else {
            // Launched by macOS to deliver a notification action callback.
            DispatchQueue.main.asyncAfter(deadline: .now() + 5.0) {
                if !self.handledAction {
                    NSApp.terminate(nil)
                }
            }
        }
    }

    private func parseSnoozeMinutes(_ raw: String?) -> Int? {
        guard let raw = raw, let mins = Int(raw), mins > 0, mins <= 1440 else {
            return nil
        }
        return mins
    }

    private func registerCategory(center: UNUserNotificationCenter, snoozeMinutes: Int?) {
        let moveAction = UNNotificationAction(
            identifier: Self.moveActionId,
            title: "动一动（约 30 秒）",
            options: [.foreground]
        )
        let snoozeTitle = snoozeMinutes.map { "稍后 \($0) 分钟" } ?? "稍后提醒"
        let snoozeAction = UNNotificationAction(
            identifier: Self.snoozeActionId,
            title: snoozeTitle,
            options: []
        )
        let category = UNNotificationCategory(
            identifier: Self.categoryId,
            actions: [moveAction, snoozeAction],
            intentIdentifiers: [],
            options: [.customDismissAction]
        )
        center.setNotificationCategories([category])
    }

    private func isValidLoopbackPort(_ port: Int?) -> Bool {
        guard let port = port else { return true }
        return port >= 1 && port <= 65535
    }

    private func hasMalformedEmptyPort(_ url: URL) -> Bool {
        let abs = url.absoluteString
        return abs.contains("127.0.0.1:/")
            || abs.contains("127.0.0.1:?")
            || abs.contains("127.0.0.1:#")
            || abs.hasSuffix("127.0.0.1:")
    }

    private func isValidStudioUrl(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "http",
              url.host == "127.0.0.1",
              url.user == nil,
              url.password == nil,
              !hasMalformedEmptyPort(url),
              isValidLoopbackPort(url.port) else {
            return false
        }
        return url.path.isEmpty || url.path == "/"
    }

    private func isValidSnoozeUrl(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "http",
              url.host == "127.0.0.1",
              url.user == nil,
              url.password == nil,
              !hasMalformedEmptyPort(url),
              isValidLoopbackPort(url.port),
              url.path == "/api/snooze",
              url.query == nil,
              url.fragment == nil else {
            return false
        }
        return true
    }

    private func writeStatus(_ statusFile: String?, _ payload: [String: Any]) {
        guard let path = statusFile, !path.isEmpty else { return }
        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: []) else {
            return
        }
        let url = URL(fileURLWithPath: path)
        try? data.write(to: url, options: .atomic)
    }

    private func requestAuthorizationMode(center: UNUserNotificationCenter, statusFile: String?) {
        center.requestAuthorization(options: [.alert, .sound]) { granted, error in
            var payload: [String: Any] = [
                "ok": true,
                "authorized": granted,
            ]
            if let error = error {
                payload["error"] = error.localizedDescription
            }
            self.writeStatus(statusFile, payload)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
                NSApp.terminate(nil)
            }
        }
    }

    private func deliverNotification(center: UNUserNotificationCenter, args: [String: String], statusFile: String?) {
        center.getNotificationSettings { settings in
            let status = settings.authorizationStatus
            let isAuthorized: Bool
            if #available(macOS 11.0, *) {
                isAuthorized = (status == .authorized || status == .provisional)
            } else {
                isAuthorized = (status == .authorized)
            }

            guard isAuthorized, !self.postedNotification else {
                self.writeStatus(statusFile, [
                    "ok": false,
                    "error": "not_authorized",
                ])
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
                    if !self.handledAction {
                        NSApp.terminate(nil)
                    }
                }
                return
            }
            self.postedNotification = true

            let content = UNMutableNotificationContent()
            content.title = args["title"] ?? "TokenMove 能量已满 · 动 30 秒重置"
            content.body = args["body"] ?? "点击「动一动」打开本地核验页，或点击「稍后提醒」。"
            content.sound = .default
            content.categoryIdentifier = Self.categoryId

            var userInfo: [AnyHashable: Any] = [:]
            if let studioUrl = args["studio-url"],
               let url = URL(string: studioUrl),
               self.isValidStudioUrl(url) {
                userInfo["studioUrl"] = studioUrl
            }
            if let snoozeUrl = args["snooze-url"],
               let url = URL(string: snoozeUrl),
               self.isValidSnoozeUrl(url) {
                userInfo["snoozeUrl"] = snoozeUrl
            }
            if let breakId = args["break-id"], !breakId.isEmpty {
                userInfo["breakId"] = breakId
            }
            if let homeDir = args["home-dir"], !homeDir.isEmpty {
                userInfo["homeDir"] = homeDir
            }
            content.userInfo = userInfo

            let request = UNNotificationRequest(
                identifier: "tokenmove-due-\(UUID().uuidString)",
                content: content,
                trigger: nil
            )

            center.add(request) { error in
                if let error = error {
                    self.writeStatus(statusFile, [
                        "ok": false,
                        "error": error.localizedDescription,
                    ])
                } else {
                    self.writeStatus(statusFile, ["ok": true])
                }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                    if !self.handledAction {
                        NSApp.terminate(nil)
                    }
                }
            }
        }
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .sound])
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        handledAction = true
        let userInfo = response.notification.request.content.userInfo

        if response.actionIdentifier == Self.moveActionId ||
            response.actionIdentifier == UNNotificationDefaultActionIdentifier {
            if let studioUrl = userInfo["studioUrl"] as? String,
               let url = URL(string: studioUrl),
               isValidStudioUrl(url) {
                NSWorkspace.shared.open(url)
            }
            completionHandler()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
                NSApp.terminate(nil)
            }
            return
        }

        if response.actionIdentifier == Self.snoozeActionId,
           let snoozeUrl = userInfo["snoozeUrl"] as? String,
           let url = URL(string: snoozeUrl),
           isValidSnoozeUrl(url) {
            var request = URLRequest(url: url)
            request.httpMethod = "POST"
            request.timeoutInterval = 3.0
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            if let homeDir = userInfo["homeDir"] as? String, !homeDir.isEmpty {
                let tokenUrl = URL(fileURLWithPath: homeDir).appendingPathComponent("auth.token")
                if let rawToken = try? String(contentsOf: tokenUrl, encoding: .utf8) {
                    let token = rawToken.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !token.isEmpty {
                        request.setValue(token, forHTTPHeaderField: "X-TokenMove-Token")
                    }
                }
            }
            var bodyObj: [String: Any] = [:]
            if let breakId = userInfo["breakId"] as? String, !breakId.isEmpty {
                bodyObj["breakId"] = breakId
            }
            if let bodyData = try? JSONSerialization.data(withJSONObject: bodyObj, options: []) {
                request.httpBody = bodyData
            } else {
                request.httpBody = Data("{}".utf8)
            }

            let task = snoozeSession.dataTask(with: request) { _, _, _ in
                completionHandler()
                DispatchQueue.main.async {
                    NSApp.terminate(nil)
                }
            }
            task.resume()
            return
        }

        completionHandler()
        DispatchQueue.main.async {
            NSApp.terminate(nil)
        }
    }

    private func parseArgs(_ args: [String]) -> [String: String] {
        var parsed: [String: String] = [:]
        var index = 0
        while index < args.count {
            let arg = args[index]
            if arg.hasPrefix("--") {
                let key = String(arg.dropFirst(2))
                if key == "notify" || key == "authorize" {
                    parsed[key] = "true"
                } else if index + 1 < args.count {
                    parsed[key] = args[index + 1]
                    index += 1
                }
            }
            index += 1
        }
        return parsed
    }
}

let app = NSApplication.shared
let delegate = NotifierAppDelegate()
app.delegate = delegate
app.run()
`;
