import Foundation

let packet = #"{"format":"botcamp.sync","version":1,"note":"é"}"#
precondition(SharePayload.alreadyWaiting(packet, in: ["text", packet]))
precondition(!SharePayload.alreadyWaiting(packet, in: []))
precondition(!SharePayload.alreadyWaiting(packet + " ", in: [packet]))
precondition(!SharePayload.alreadyWaiting(packet.decomposedStringWithCanonicalMapping, in: [packet]))
precondition(!SharePayload.alreadyWaiting("hello", in: ["hello"]))
precondition(!SharePayload.alreadyWaiting("botcamp.sync", in: ["botcamp.sync"]))

func decode(_ data: Substring) -> String {
    String(data: Data(base64Encoded: String(data))!, encoding: .utf8)!
}

while let line = readLine() {
    let fields = line.split(separator: ":", omittingEmptySubsequences: false)
    print(SharePayload.link(site: decode(fields[0]), text: decode(fields[1]))?.absoluteString ?? "INVALID")
}
