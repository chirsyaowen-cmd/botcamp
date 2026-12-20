import AppIntents
import Foundation

/// Opens the host for review. Even a preconfigured automation cannot submit a draft.
struct CaptureIntent: AppIntent {
    static var title: LocalizedStringResource = "在 BotCamp 核对文字"
    static var description = IntentDescription("暂存在本机，再由你决定是否交给指定的 BotCamp 服务。")
    static var openAppWhenRun: Bool = true
    static var authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication

    @Parameter(title: "待核对的文字", requestValueDialog: "要整理哪段文字？")
    var text: String

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        guard SharePayload.valid(text) else {
            return .result(dialog: "请输入 1 到 4000 位纯文本。")
        }
        do {
            if try Inbox.save(text) == .alreadyWaiting {
                return .result(dialog: "相同的记忆草稿已在待核对区，保留时间没有延长。请尽快核对。")
            }
            return .result(dialog: "已暂存到 BotCamp，请在应用中核对。")
        } catch {
            return .result(dialog: "暂存失败，请打开 BotCamp 检查待核对区。")
        }
    }
}

struct CaptureShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: CaptureIntent(),
            phrases: ["在 \(.applicationName) 核对文字", "把需求交给 \(.applicationName)"],
            shortTitle: "核对分享文字",
            systemImageName: "square.and.arrow.down"
        )
        AppShortcut(
            intent: MemorySyncIntent(),
            phrases: ["用 \(.applicationName) 生成记忆提示词"],
            shortTitle: "生成记忆提示词",
            systemImageName: "clock.arrow.circlepath"
        )
    }
}

extension MemorySource: AppEnum {
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "聊天应用"
    static var caseDisplayRepresentations: [Self: DisplayRepresentation] = [
        .doubao: "豆包", .chatgpt: "ChatGPT", .claude: "Claude", .codex: "Codex"
    ]
}

extension MemoryMode: AppEnum {
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "整理范围"
    static var caseDisplayRepresentations: [Self: DisplayRepresentation] = [
        .once: "本次对话", .halfday: "最近半天", .scheduled: "定时任务"
    ]
}

/// Only the public instruction is returned. No chat text, clipboard or credentials are read.
struct MemorySyncIntent: AppIntent {
    static var title: LocalizedStringResource = "生成 BotCamp 记忆提示词"
    static var description = IntentDescription("返回一段提示词供你使用。不会读取聊天、创建定时任务或提交资料。")
    static var authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication

    @Parameter(title: "聊天应用", default: .doubao)
    var source: MemorySource
    @Parameter(title: "整理范围", default: .halfday)
    var mode: MemoryMode

    func perform() async throws -> some IntentResult & ReturnsValue<String> {
        guard let prompt = mode.prompt(for: source, schedule: .saved()) else {
            throw MissingPrompt()
        }
        return .result(value: prompt)
    }

    private struct MissingPrompt: LocalizedError {
        var errorDescription: String? { "无法读取提示词，请检查 BotCamp 安装。" }
    }
}
