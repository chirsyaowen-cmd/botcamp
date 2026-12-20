import Foundation

enum MemorySource: String, CaseIterable {
    case doubao, chatgpt, claude, codex
    var name: String {
        switch self {
        case .doubao: return "豆包"
        case .chatgpt: return "ChatGPT"
        case .claude: return "Claude"
        case .codex: return "Codex"
        }
    }
}

/// An explicit, local human checkpoint. Neither notifications nor opening the
/// browser are proof that an assistant saw any chat or a server accepted it.
struct MemoryReviewWindow: Equatable {
    let source: MemorySource
    let since: Date
    let through: Date

    // The prompt covers elapsed time, even on a 23- or 25-hour local day.
    var recentStart: Date { through.addingTimeInterval(-12 * 60 * 60) }
    var needsBackfill: Bool { since < recentStart }
}

/// Local wall-clock times. No fixed UTC offset or 12-hour countdown across DST.
struct MemorySchedule: Equatable {
    let minutes: Int

    init(minutes: Int = 540) {
        self.minutes = (0..<720).contains(minutes) ? minutes : 540
    }

    var times: [DateComponents] {
        [0, 12].map { DateComponents(hour: minutes / 60 + $0, minute: minutes % 60) }
    }

    var at: String { String(format: "%02d:%02d", minutes / 60, minutes % 60) }
    var previousAt: String { String(format: "%02d:%02d", minutes / 60 + 12, minutes % 60) }

    fileprivate static let key = "memory.halfday.minutes"
    static func saved(in defaults: UserDefaults = .standard) -> Self {
        Self(minutes: defaults.object(forKey: key) as? Int ?? 540)
    }
}

@MainActor
protocol MemoryAlarmCenter {
    func authorized(request: Bool) async throws -> Bool
    func scheduled(ids: [String], times: [DateComponents]) async -> Bool
    func replace(id: String, at time: DateComponents) async throws
    func cancel(ids: [String])
}

/// The system can replace a single pending request, but cannot atomically replace a pair.
/// Record the new preference only once both requests are accepted.
@MainActor
final class MemoryReminderPlan {
    enum Action { case refresh, enable, disable, change(MemorySchedule), reviewed(MemoryReviewWindow) }
    enum Notice { case denied, restored, failed, stale }
    static let ids = ["botcamp.memory.am", "botcamp.memory.pm"]
    private static let enabledKey = "memory.halfday.enabled"
    private static let reviewKey = "memory.halfday.reviewed"
    private static let offsetKey = "memory.halfday.utcOffset"
    private let defaults: UserDefaults
    private let center: MemoryAlarmCenter
    private let clock: () -> Date
    private let zone: TimeZone
    private(set) var enabled: Bool
    private(set) var schedule: MemorySchedule

    init(center: MemoryAlarmCenter, defaults: UserDefaults = .standard,
         clock: @escaping () -> Date = Date.init, zone: TimeZone = .autoupdatingCurrent) {
        self.defaults = defaults
        self.center = center
        self.clock = clock
        self.zone = zone
        enabled = defaults.bool(forKey: Self.enabledKey)
        schedule = .saved(in: defaults)
    }

    // Never advance beyond the second the person actually saw on screen.
    private var instant: Date {
        Date(timeIntervalSince1970: floor(clock().timeIntervalSince1970))
    }

    private var checkpoints: [String: Date] {
        get { defaults.dictionary(forKey: Self.reviewKey) as? [String: Date] ?? [:] }
        set { defaults.set(newValue, forKey: Self.reviewKey) }
    }

    func window(for source: MemorySource) -> MemoryReviewWindow? {
        guard enabled, let since = checkpoints[source.rawValue] else { return nil }
        return MemoryReviewWindow(source: source, since: since, through: instant)
    }

    func apply(_ action: Action) async -> Notice? {
        var next = schedule
        var request = false
        switch action {
        case .disable:
            disable()
            return nil
        case .refresh, .reviewed:
            guard enabled else {
                // Also clear orphaned requests if the app quit mid-install.
                disable()
                return nil
            }
        case .enable: request = true
        case .change(let time):
            next = time
            if !enabled {
                save(next)
                return nil
            }
        }

        do {
            guard try await center.authorized(request: request) else {
                disable()
                return .denied
            }
            if case .reviewed(let review) = action {
                guard let current = window(for: review.source), review.since == current.since,
                      review.through > current.since, review.through <= current.through else { return .stale }
                checkpoints[review.source.rawValue] = review.through
                return nil
            }
            let localOffset = zone.secondsFromGMT(for: clock())
            // A matching pair may have been installed before a clock change.
            let cursor = enabled ? checkpoints : [:]
            if enabled, next == schedule, MemorySource.allCases.allSatisfy({ cursor[$0.rawValue] != nil }),
               defaults.object(forKey: Self.offsetKey) as? Int == localOffset,
               await center.scheduled(ids: Self.ids, times: next.times) {
                return nil
            }
            try await install(next)
            let now = instant
            checkpoints = Dictionary(uniqueKeysWithValues: MemorySource.allCases.map {
                ($0.rawValue, cursor[$0.rawValue] ?? now)
            })
            defaults.set(localOffset, forKey: Self.offsetKey)
            save(next)
            defaults.set(true, forKey: Self.enabledKey)
            enabled = true
            return nil
        } catch {
            if enabled, next != schedule, (try? await center.authorized(request: false)) == true {
                do {
                    try await install(schedule)
                    return .restored
                } catch { /* A partial rollback must not leave an incorrect reminder active. */ }
            }
            disable()
            return .failed
        }
    }

    private func install(_ schedule: MemorySchedule) async throws {
        for (id, time) in zip(Self.ids, schedule.times) {
            try await center.replace(id: id, at: time)
        }
        guard await center.scheduled(ids: Self.ids, times: schedule.times) else {
            throw CocoaError(.fileWriteUnknown)
        }
    }

    private func save(_ schedule: MemorySchedule) {
        self.schedule = schedule
        defaults.set(schedule.minutes, forKey: MemorySchedule.key)
    }

    private func disable() {
        defaults.set(false, forKey: Self.enabledKey)
        enabled = false
        defaults.removeObject(forKey: Self.offsetKey)
        defaults.removeObject(forKey: Self.reviewKey)
        center.cancel(ids: Self.ids)
    }
}

enum MemoryMode: String, CaseIterable {
    case once, halfday, scheduled

    var label: String {
        switch self {
        case .once: return "本次对话"
        case .halfday: return "最近半天"
        case .scheduled: return "定时任务"
        }
    }

    // Keep the native standalone bundle and the TypeScript contract in lockstep.
    // tests/check.py compares the rendered prompts byte for byte.
    private static let halfdayRange = "先看有无前文，本指令是第一条消息时只输出下面不带 now 的 none 示例，不得编造时间。只处理过去 12 小时。请用系统记录的时间先排除范围外的消息。起点为当前时间减 12 小时，早于起点或晚于当前的一律不得引用。若全部过期，返回 none 和空数组。now 填系统当前时间，at 填 quote 的实际消息时间，previousAt 填 previous 的消息时间。都用带时区的 ISO 8601 时间，格式 YYYY-MM-DDTHH:mm:ss±HH:mm。空数组时不加任何时间字段。时间不明用 partial，省略时间字段并跳过不能核对的条目，不能猜。只从最近的 user 发言往前查到时间起点。每件独立的新需求各写一条 add。不相关或过期的内容不能充当旧句。修正和撤回只在时限内有同一件事的旧句时记录。"

    private func instruction(_ schedule: MemorySchedule) -> String {
        switch self {
        case .once: return "本次只整理上文中本人愿意分享的合作信息。先检查每条 user 消息，只要表示不允许分享或保存，就整条跳过，包括后面的每一句。如果只有授权或禁止分享的消息，使用 current 和空数组。"
        case .halfday: return Self.halfdayRange
        case .scheduled:
            return "请按我的本地时间每天 \(schedule.at) 和 \(schedule.previousAt)，\(Self.halfdayRange)如果当前不支持定时任务，请说明并只执行这一次，不要声称已设置。"
        }
    }

    private static let template = Bundle.main.url(forResource: "MemorySyncPrompt", withExtension: "txt")
        .flatMap { try? String(contentsOf: $0, encoding: .utf8) }?
        .trimmingCharacters(in: .newlines)

    func prompt(for source: MemorySource, schedule: MemorySchedule = MemorySchedule(),
                template: String? = Self.template) -> String? {
        guard let template, ["{{name}}", "{{mode}}", "{{source}}", "{{now}}", "{{at}}", "{{previousAt}}"]
            .allSatisfy(template.contains) else { return nil }
        let result = template
            .replacingOccurrences(of: "{{name}}", with: source.name)
            .replacingOccurrences(of: "{{source}}", with: source.rawValue)
            .replacingOccurrences(of: "{{mode}}", with: instruction(schedule))
            .replacingOccurrences(of: "{{now}}", with: self == .once ? "" : #","now":"<当前时间>""#)
            .replacingOccurrences(of: "{{at}}", with: self == .once ? "" : #""at":"<消息时间>","#)
            .replacingOccurrences(of: "{{previousAt}}", with: self == .once ? "" : #","previousAt":"<旧消息时间>""#)
        guard !result.contains("{{") else { return nil }
        guard self == .once else { return result }
        let consent = source == .doubao
            ? "先区分两种意思。拒绝保存或分享是拒绝授权，整条消息不得摘录，也不能作为 boundary。只有这种消息时返回 current 和空数组 []。撤回原需求是更新合作状态，必须输出 retire。"
            : "禁止分享或保存的指令不能记为 boundary，包含这种指令的整条发言都要跳过。"
        return result + "\n最后检查一遍：更正和取消都需要两句不同的原话，previous 来自较早的 user 消息，text 和 quote 来自较晚的 user 消息。不再需要原来的事项时，必须保留一条 retire 变更供本人核对。" +
            consent + "如果同一件事先提出再取消，提取的是取消这件事的事实。此时 items 只有一条 retire，不能是空数组。例如先想租相机、后来取消租赁，应记为撤回，不能遗漏。这里只演示分类，禁止把示例写入结果。"
    }
}
