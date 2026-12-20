import Foundation

enum SharePayload {
    static let limit = 4_000
    private static let allowed = CharacterSet(charactersIn:
        "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.!~*'()")

    // Match the Android policy. Never infer the target from shared content.
    static func origin(_ input: String) -> String? {
        guard input.utf8.count <= 270,
              input.utf8.allSatisfy({ (33...126).contains($0) }) else { return nil }
        var target = input.lowercased()
        guard target.hasPrefix("https://") else { return nil }
        target.removeFirst(8)
        if target.hasSuffix("/") { target.removeLast() }
        let parts = target.split(separator: ":", omittingEmptySubsequences: false)
        guard parts.count == 1 || parts.count == 2, parts[0].count <= 253 else { return nil }
        let labels = parts[0].split(separator: ".", omittingEmptySubsequences: false)
        guard labels.count > 1, let tld = labels.last, tld.count >= 2,
              tld.allSatisfy({ $0.isLetter }) else { return nil }
        for label in labels {
            guard (1...63).contains(label.count), !label.hasPrefix("xn--"),
                  !label.hasPrefix("-"), !label.hasSuffix("-"),
                  label.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "-" }) else { return nil }
        }
        var base = "https://" + String(parts[0])
        if parts.count == 2 {
            guard let port = UInt16(parts[1]), port > 0, String(port) == parts[1] else { return nil }
            if port != 443 { base += ":\(port)" }
        }
        return base
    }

    static func valid(_ text: String) -> Bool {
        guard text.utf16.count <= limit else { return false }
        var hasContent = false
        for scalar in text.unicodeScalars {
            if scalar.properties.generalCategory == .control {
                guard scalar == "\t" || scalar == "\r" || scalar == "\n" else { return false }
            } else if !scalar.properties.isWhitespace && scalar.value != 0xfeff {
                hasContent = true
            }
        }
        return hasContent
    }

    // Coalesce only byte-identical, still-queued sync packets. Different
    // spellings, edits and repeated ordinary messages remain separate drafts.
    static func alreadyWaiting(_ text: String, in queue: [String]) -> Bool {
        guard valid(text), queue.contains(where: { text.utf8.elementsEqual($0.utf8) }),
              let data = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any]
        else { return false }
        return data["format"] as? String == "botcamp.sync"
    }

    static func link(site: String, text: String) -> URL? {
        guard let base = origin(site), valid(text),
              let fragment = text.addingPercentEncoding(withAllowedCharacters: allowed) else { return nil }
        return URL(string: base + "/#bc-share=" + fragment)
    }
}
