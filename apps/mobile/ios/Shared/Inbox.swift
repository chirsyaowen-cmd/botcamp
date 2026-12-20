import Foundation

/// Store the selected text alone. Never treat any part of it as a destination or a grant.
enum Inbox {
    enum InputError: Error { case invalidText }
    enum Receipt { case stored, alreadyWaiting }
    static let changed = Notification.Name("BotCampInboxChanged")

    private struct Entry: Codable {
        let text: String
        let date: Date
    }

    private static func directory() throws -> URL {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "BotCampGroup") as? String,
              let root = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
        else { throw CocoaError(.fileWriteNoPermission) }
        var folder = root.appendingPathComponent("Drafts", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
                                                 attributes: [.protectionKey: FileProtectionType.complete])
        var flags = URLResourceValues()
        flags.isExcludedFromBackup = true
        try folder.setResourceValues(flags)
        return folder
    }

    // The extension and a shortcut may both write while the app is taking an entry.
    private static func edit<T>(_ action: @escaping (URL) throws -> T) throws -> T {
        let folder = try directory()
        var error: NSError?
        var outcome: Result<T, Error>?
        NSFileCoordinator(filePresenter: nil).coordinate(
            writingItemAt: folder, options: [], error: &error
        ) { coordinated in
            outcome = Result { try action(coordinated) }
        }
        if let error { throw error }
        guard let outcome else { throw CocoaError(.fileWriteUnknown) }
        return try outcome.get()
    }

    // Expiration is enforced on every access, including a cold start after suspension.
    private static func pending(_ folder: URL) throws -> [(URL, Entry)] {
        let files = try FileManager.default.contentsOfDirectory(at: folder,
            includingPropertiesForKeys: nil, options: .skipsHiddenFiles)
        var found: [(URL, Entry)] = []
        for file in files where file.pathExtension == "json" {
            let data = try Data(contentsOf: file)
            guard let entry = try? JSONDecoder().decode(Entry.self, from: data),
                  SharePayload.valid(entry.text), (-900.0...0.0).contains(entry.date.timeIntervalSinceNow)
            else {
                try FileManager.default.removeItem(at: file)
                continue
            }
            found.append((file, entry))
        }
        return found.sorted { $0.1.date < $1.1.date }
    }

    static func save(_ text: String) throws -> Receipt {
        guard SharePayload.valid(text) else { throw InputError.invalidText }
        let receipt: Receipt = try edit { folder in
            let entries = try pending(folder)
            if SharePayload.alreadyWaiting(text, in: entries.map({ $0.1.text })) { return .alreadyWaiting }
            guard entries.count < 8 else { throw CocoaError(.fileWriteOutOfSpace) }
            let path = folder.appendingPathComponent(UUID().uuidString + ".json")
            let data = try JSONEncoder().encode(Entry(text: text, date: Date()))
            try data.write(to: path, options: [.atomic, .completeFileProtection])
            return .stored
        }
        NotificationCenter.default.post(name: changed, object: nil)
        return receipt
    }

    static func take() throws -> String? {
        try edit { folder in
            guard let (file, entry) = try pending(folder).first else { return nil }
            try FileManager.default.removeItem(at: file)
            return entry.text
        }
    }

    static func clear() throws {
        try edit { folder in
            for (file, _) in try pending(folder) { try FileManager.default.removeItem(at: file) }
        }
    }
}
