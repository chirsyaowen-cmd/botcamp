import SwiftUI
import UniformTypeIdentifiers
import UIKit

final class ShareViewController: UIViewController {
    private var content: UIHostingController<CaptureView>?

    override func viewDidLoad() {
        super.viewDidLoad()
        let actions = CaptureView(done: { [weak self] in
            self?.extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
        }, cancel: { [weak self] in
            self?.extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
        })
        let host = UIHostingController(rootView: actions)
        addChild(host)
        view.addSubview(host.view)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleHeight, .flexibleWidth]
        host.didMove(toParent: self)
        content = host

        guard let items = extensionContext?.inputItems as? [NSExtensionItem], items.count == 1,
              let providers = items.first?.attachments, providers.count == 1,
              let provider = providers.first,
              provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
              provider.canLoadObject(ofClass: NSString.self)
        else { host.rootView.received = ""; return }

        provider.loadObject(ofClass: NSString.self) { [weak self] value, _ in
            let text: String
            if let value = value as? NSString, value.length <= SharePayload.limit {
                text = value as String
            } else { text = "" }
            DispatchQueue.main.async {
                self?.content?.rootView.received = SharePayload.valid(text) ? text : ""
            }
        }
    }
}

private struct CaptureView: View {
    let done: () -> Void
    let cancel: () -> Void
    var received: String?
    @State private var receipt: Inbox.Receipt?
    @State private var failed = false

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 16) {
                if let receipt {
                    Label("已保存在本机", systemImage: "checkmark.circle.fill").font(.headline)
                    if receipt == .alreadyWaiting {
                        Text("相同的草稿已在待核对区，仍按首次暂存时间保留 15 分钟。请尽快打开 BotCamp。")
                    } else {
                        Text("请在 15 分钟内打开 BotCamp，选择可信站点继续整理。")
                    }
                    Button("完成", action: done).buttonStyle(.borderedProminent).tint(Color.botCampPrimary)
                } else if let received {
                    if received.isEmpty {
                        Text("只接收一段纯文本，最多 4000 位。请先在原应用选中要分享的内容。")
                    } else {
                        Text("只存到本机待核对区，暂不发送。请勿包含机密或他人隐私。")
                        ScrollView {
                            Text(verbatim: received).frame(maxWidth: .infinity, alignment: .leading)
                        }
                        if failed {
                            Text("没有保存成功。请先打开 BotCamp 清理待核对区，或检查共享权限。")
                                .foregroundStyle(.red)
                        }
                        Button("存到本机，稍后打开 BotCamp") {
                            do {
                                receipt = try Inbox.save(received)
                            } catch { failed = true }
                        }.buttonStyle(.borderedProminent).tint(Color.botCampPrimary)
                    }
                } else {
                    ProgressView("正在读取你选择的文字")
                }
            }
            .padding()
            .navigationTitle("分享给 BotCamp")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if receipt == nil {
                    ToolbarItem(placement: .cancellationAction) { Button("取消", action: cancel) }
                }
            }
        }
        .tint(Color.botCampAccent)
    }
}
