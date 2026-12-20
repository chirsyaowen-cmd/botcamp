import SwiftUI

@main
struct BotCampApp: App {
    @UIApplicationDelegateAdaptor(MemoryReminders.self) private var reminders
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            ReviewView().environmentObject(reminders).tint(Color.botCampAccent)
        }
        .onChange(of: phase) { next in
            if next == .active { reminders.apply(.refresh) }
        }
    }
}

private struct ReviewView: View {
    @EnvironmentObject private var reminders: MemoryReminders
    @Environment(\.scenePhase) private var phase
    @Environment(\.openURL) private var openURL
    @AppStorage("trustedOrigin") private var site = ""
    @State private var text = ""
    @State private var message = ""
    @State private var siteInput = ""
    @State private var changeSite = false
    @State private var approveLink = false
    @State private var confirmClear = false
    @State private var summary: String?
    @State private var busy = false

    private var origin: String? { SharePayload.origin(site) }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Button {
                        reminders.showPrompt = true
                    } label: {
                        HStack {
                            Label("从助手对话整理记忆", systemImage: "clock.arrow.circlepath")
                            Spacer()
                            Image(systemName: "chevron.right").foregroundColor(.secondary)
                        }
                    }
                }
                Section {
                    TextEditor(text: $text).frame(minHeight: 156)
                        .autocorrectionDisabled()
                        .accessibilityLabel("待分享的文字")
                        .onChange(of: text) { _ in summary = nil; message = "" }
                    HStack {
                        Text("\(text.utf16.count) / \(SharePayload.limit)").monospacedDigit()
                        Spacer()
                        Button("取下一条", action: { takeNext(quiet: false) }).disabled(!text.isEmpty)
                    }
                    if !message.isEmpty { Text(message).font(.callout) }
                } header: {
                    Label("核对分享内容", systemImage: "square.and.pencil")
                } footer: {
                    Text("从聊天应用分享纯文本后打开 BotCamp，或在此输入。记忆同步请保留完整 JSON，不要摘要。待取文字在本机保留 15 分钟，读取时移除。")
                }
                if OnDeviceSummary.available && !text.contains("botcamp.sync") {
                    Section("使用本机模型") {
                        if busy { ProgressView("正在处理") }
                        if let summary {
                            Text(verbatim: summary)
                            Button("采用这段摘要") { text = summary }
                            Button("保留原文") { self.summary = nil }
                        } else {
                            Button("在本机生成摘要") { summarize() }
                                .disabled(busy || !SharePayload.valid(text))
                        }
                        Text("模型可能遗漏或误解条件，采用前请核对。").font(.footnote)
                    }
                }
                Section {
                    Text(verbatim: origin ?? "尚未设置")
                    Button("设置可信站点") { siteInput = site; changeSite = true }
                } header: {
                    Text("BotCamp 站点")
                } footer: {
                    Text("请移除机密和敏感信息。网址片段包含这段文字，浏览器、历史记录或同步服务可能保留副本。")
                }
                Section {
                    Button("继续到 BotCamp") { approveLink = true }
                        .disabled(origin == nil || !SharePayload.valid(text) || busy || summary != nil)
                    if !text.isEmpty { Button("丢弃当前草稿", role: .destructive) { text = "" } }
                    Button("清空本机待核对区", role: .destructive) { confirmClear = true }
                }
            }
            .scrollContentBackground(.hidden)
            .background(Color.botCampCanvas)
            .navigationTitle("BotCamp")
            .navigationDestination(isPresented: $reminders.showPrompt) { MemorySyncView() }
            .onAppear { takeNext(quiet: true) }
            .onChange(of: phase) { next in
                if next == .active { takeNext(quiet: true) }
            }
            .onReceive(NotificationCenter.default.publisher(for: Inbox.changed)) { _ in takeNext(quiet: true) }
            .sheet(isPresented: $changeSite) { siteEditor }
            .alert("打开 \(origin ?? "") ？", isPresented: $approveLink) {
                Button("返回修改", role: .cancel) {}
                Button("打开并在本机保留草稿") { proceed(keepDraft: true) }
                Button("打开后移除本机草稿") { proceed(keepDraft: false) }
            } message: {
                Text("请在网页中再次核对账号、资料与分享范围。浏览器打开不代表提交成功。网络不稳时可暂留草稿，退出应用后无法恢复。")
            }
            .confirmationDialog("将删除本机草稿和所有待取文字", isPresented: $confirmClear,
                                titleVisibility: .visible) {
                Button("全部删除", role: .destructive) {
                    text = ""
                    do { try Inbox.clear() } catch { message = "未能清理待取内容，请检查共享权限。" }
                }
            }
        }
        .privacySensitive()
        .overlay {
            if phase != .active { Color(uiColor: .systemBackground).ignoresSafeArea() }
        }
    }

    private var siteEditor: some View {
        NavigationStack {
            Form {
                TextField("https://camp.example.org", text: $siteInput)
                    .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                Text("填写可信的 HTTPS 域名和可选端口，不含路径或参数。请勿照抄分享文字中推荐的网址。")
                if let base = SharePayload.origin(siteInput) { Text(verbatim: base) }
            }
            .navigationTitle("设置站点")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { changeSite = false } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("确认站点") {
                        if let base = SharePayload.origin(siteInput) { site = base; changeSite = false }
                    }.disabled(SharePayload.origin(siteInput) == nil)
                }
            }
        }
    }

    private func takeNext(quiet: Bool) {
        guard text.isEmpty else { return }
        do {
            if let value = try Inbox.take() {
                text = value
                reminders.showPrompt = false
            }
            else if !quiet { message = "没有待取的文字，可能已超过 15 分钟。" }
        } catch { message = "无法打开待核对区。请检查共享权限，也可以直接输入。" }
    }

    private func summarize() {
        let source = text
        busy = true
        Task { @MainActor in
            defer { busy = false }
            do {
                let result = try await OnDeviceSummary.draft(source)
                if text == source { summary = result }
            } catch { message = "本机暂时无法整理，已保留原文，请自行核对。" }
        }
    }

    private func proceed(keepDraft: Bool) {
        guard !busy, let url = SharePayload.link(site: site, text: text) else { return }
        busy = true
        let original = text
        openURL(url) { accepted in
            busy = false
            guard text.utf8.elementsEqual(original.utf8) else { return }
            if !accepted { message = "打开失败，请检查浏览器设置。" }
            else if keepDraft { message = "已保留本机草稿。请先确认网页是否收到，完成后请丢弃本机草稿。" }
            else { text = "" }
        }
    }
}
