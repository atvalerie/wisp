import Foundation

/// A session's events kept on the phone, one JSON line each, so opening a session folds what is
/// here at once and asks the core only for what came after. Without it every open replays the
/// whole log over the network, which took up to a minute on the web client.
final class EventCache: @unchecked Sendable {
    private let root: URL
    private let queue = DispatchQueue(label: "wisp.cache")

    init(root: URL) {
        self.root = root
    }

    static var standard: EventCache {
        let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
        return EventCache(root: base.appendingPathComponent("events", isDirectory: true))
    }

    private func file(core: String, session: String) -> URL {
        let safe = session.filter { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }
        return root.appendingPathComponent(String(core.prefix(16)), isDirectory: true).appendingPathComponent("\(safe).jsonl")
    }

    /// The stored events in order, cut at the first gap or line that does not parse.
    func load(core: String, session: String) async -> [JSON] {
        let url = file(core: core, session: session)
        return await withCheckedContinuation { c in
            queue.async {
                guard let data = try? Data(contentsOf: url) else { return c.resume(returning: []) }
                var out: [JSON] = []
                for line in data.split(separator: 10) {
                    guard let e = JSON.parse(Data(line)), e["seq"]?.int == out.count else { break }
                    out.append(e)
                }
                c.resume(returning: out)
            }
        }
    }

    /// Adds events after those stored. The caller hands them over in seq order with no gap.
    func append(core: String, session: String, _ events: [JSON]) {
        guard !events.isEmpty else { return }
        let url = file(core: core, session: session)
        var lines = Data()
        for e in events {
            lines += Data(e.encoded.utf8)
            lines.append(10)
        }
        let data = lines
        queue.async {
            let fm = FileManager.default
            try? fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            if !fm.fileExists(atPath: url.path) { _ = fm.createFile(atPath: url.path, contents: nil) }
            guard let handle = try? FileHandle(forWritingTo: url) else { return }
            defer { try? handle.close() }
            _ = try? handle.seekToEnd()
            try? handle.write(contentsOf: data)
        }
    }

    func drop(core: String, session: String) {
        let url = file(core: core, session: session)
        queue.async { try? FileManager.default.removeItem(at: url) }
    }

    func dropCore(_ core: String) {
        let dir = root.appendingPathComponent(String(core.prefix(16)), isDirectory: true)
        queue.async { try? FileManager.default.removeItem(at: dir) }
    }
}
