import SwiftUI
import UserNotifications

@MainActor
private struct LocalAlarms: MemoryAlarmCenter {
    private let center = UNUserNotificationCenter.current()

    func authorized(request: Bool) async throws -> Bool {
        let settings = await center.notificationSettings()
        switch settings.authorizationStatus {
        case .authorized, .provisional, .ephemeral: return true
        case .notDetermined where request:
            return try await center.requestAuthorization(options: [.alert, .sound])
        default: return false
        }
    }

    func scheduled(ids: [String], times: [DateComponents]) async -> Bool {
        let pending = await center.pendingNotificationRequests()
        return zip(ids, times).allSatisfy { id, time in
            guard let trigger = pending.first(where: { $0.identifier == id })?.trigger as? UNCalendarNotificationTrigger
                else { return false }
            return trigger.repeats && trigger.dateComponents == time
        }
    }

    func replace(id: String, at time: DateComponents) async throws {
        let content = UNMutableNotificationContent()
        content.title = "BotCamp"
        content.body = "可以整理这半天的变化了。轻点查看提示词。"
        content.sound = .default
        let trigger = UNCalendarNotificationTrigger(dateMatching: time, repeats: true)
        try await center.add(UNNotificationRequest(identifier: id, content: content, trigger: trigger))
    }

    func cancel(ids: [String]) {
        center.removePendingNotificationRequests(withIdentifiers: ids)
        center.removeDeliveredNotifications(withIdentifiers: ids)
    }
}

@MainActor
final class MemoryReminders: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate, ObservableObject {
    private let plan = MemoryReminderPlan(center: LocalAlarms())
    @Published var showPrompt = false
    @Published private(set) var busy = false
    @Published private(set) var notice: MemoryReminderPlan.Notice?
    private var pending: [MemoryReminderPlan.Action] = []

    var enabled: Bool { plan.enabled }
    var schedule: MemorySchedule { plan.schedule }
    func window(for source: MemorySource) -> MemoryReviewWindow? { plan.window(for: source) }

    func applicationSignificantTimeChange(_ application: UIApplication) {
        apply(.refresh)
    }

    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .sound]
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            didReceive response: UNNotificationResponse) async {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier else { return }
        let id = response.notification.request.identifier
        await MainActor.run {
            if self.enabled && MemoryReminderPlan.ids.contains(id) { self.showPrompt = true }
        }
    }

    func apply(_ action: MemoryReminderPlan.Action) {
        // Foreground and clock events may arrive during the permission dialog.
        // Coalesce refreshes while preserving the order of explicit decisions.
        if case .refresh = action, case .refresh? = pending.last { return }
        pending.append(action)
        guard !busy else { return }
        busy = true
        Task {
            while !pending.isEmpty {
                let request = pending.removeFirst()
                let result = await plan.apply(request)
                if case .refresh = request, result == nil, !enabled { continue }
                notice = result
            }
            busy = false
        }
    }
}
