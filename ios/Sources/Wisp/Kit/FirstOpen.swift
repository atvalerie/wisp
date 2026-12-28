import Foundation

/// Opens the first address that answers. Each starts `stagger` seconds after the one before, or as
/// soon as all before it failed. Later winners are closed. An error `fatal` says is final ends it all.
/// As src/client/channel.ts firstOpen.
@MainActor
func firstOpen<T>(
    _ urls: [String],
    stagger: Double = 0.25,
    open: @escaping (String) async throws -> T,
    close: @escaping (T) -> Void,
    fatal: @escaping (Error) -> Bool = { _ in false }
) async throws -> (url: String, opened: T) {
    guard !urls.isEmpty else { throw DialError("there is no address to dial") }
    let race = Race<T>(count: urls.count, close: close, fatal: fatal)
    return try await withTaskCancellationHandler {
        try await withCheckedThrowingContinuation { c in
            race.continuation = c
            race.next = { [weak race] in
                guard let race, !race.done, race.started < urls.count else { return }
                let url = urls[race.started]
                race.started += 1
                let index = race.started
                race.tasks.append(
                    Task { @MainActor in
                        do {
                            let opened = try await open(url)
                            race.won(url, opened)
                        } catch {
                            race.lost(error)
                        }
                    })
                race.tasks.append(
                    Task { @MainActor in
                        try? await Task.sleep(nanoseconds: UInt64(stagger * 1e9))
                        if race.started == index { race.next?() }
                    })
            }
            race.next?()
        }
    } onCancel: {
        Task { @MainActor in race.cancel() }
    }
}

@MainActor
private final class Race<T> {
    let count: Int
    let close: (T) -> Void
    let fatal: (Error) -> Bool
    var continuation: CheckedContinuation<(url: String, opened: T), Error>?
    var next: (() -> Void)?
    var tasks: [Task<Void, Never>] = []
    var started = 0
    var failed = 0
    var done = false

    init(count: Int, close: @escaping (T) -> Void, fatal: @escaping (Error) -> Bool) {
        self.count = count
        self.close = close
        self.fatal = fatal
    }

    func won(_ url: String, _ opened: T) {
        if done { return close(opened) }
        done = true
        continuation?.resume(returning: (url, opened))
        continuation = nil
        next = nil
    }

    func lost(_ error: Error) {
        if done { return }
        failed += 1
        if fatal(error) || failed == count {
            done = true
            continuation?.resume(throwing: error)
            continuation = nil
            next = nil
            return
        }
        if failed == started { next?() }
    }

    func cancel() {
        for t in tasks { t.cancel() }
        if done { return }
        done = true
        continuation?.resume(throwing: CancellationError())
        continuation = nil
        next = nil
    }
}
