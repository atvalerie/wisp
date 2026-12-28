import Foundation
import Observation

/// One session as the phone holds it: its folded transcript, the events kept on disk, and
/// whether the core is feeding it.
@MainActor
@Observable
final class SessionView: Identifiable {
    let id: String
    private(set) var transcript = Transcript()
    /// False until the stored events are folded. The chat shows nothing in between, which is short.
    private(set) var loaded = false
    /// True while the core sends what came after the stored events.
    var catchingUp = false
    /// True while the core sends the whole session because nothing was stored: the chat waits and
    /// draws it once, at the bottom, rather than scrolling through the replay.
    var replaying = false
    /// The turn to show at the top once the earlier turns are loaded: the first one that was whole.
    var reveal: Int?
    /// Asked for whole: a load of the earlier turns, which a reconnect must not outline again.
    @ObservationIgnored var whole = false
    @ObservationIgnored private let core: String
    @ObservationIgnored private let cache: EventCache
    @ObservationIgnored private var unsaved: [JSON] = []
    @ObservationIgnored private var flushing = false
    @ObservationIgnored private var loading: Task<Void, Never>?
    /// Streamed text waiting for the next frame, so a fast answer redraws at most 30 times a second.
    @ObservationIgnored private var deltas: [JSON] = []
    static let frame: UInt64 = 33_000_000

    init(id: String, core: String, cache: EventCache) {
        self.id = id
        self.core = core
        self.cache = cache
    }

    /// The seq the core should send from.
    var from: Int { transcript.lastSeq + 1 }

    /// Folds the stored events off the main thread, then shows them.
    func load() async {
        if loaded { return }
        if let loading { return await loading.value }
        let cache = self.cache
        let core = self.core
        let id = self.id
        let task = Task { @MainActor in
            let folded = await Task.detached(priority: .userInitiated) { () -> Transcript in
                let t = Transcript()
                for e in await cache.load(core: core, session: id) { t.event(e) }
                return t
            }.value
            self.transcript = folded
            self.loaded = true
        }
        loading = task
        await task.value
    }

    /// A line for this session: an event is kept and folded once, in order. A gap is dropped and the
    /// attach after the next connect fills it, but before an outline's end, where the core left out
    /// each turn's work. An outlined session is not kept, since the store holds whole logs only.
    func apply(_ m: JSON) {
        if m["type"]?.string == "delta" {
            deltas.append(m)
            if deltas.count == 1 {
                Task { @MainActor in
                    try? await Task.sleep(nanoseconds: Self.frame)
                    self.applyDeltas()
                }
            }
            return
        }
        // Whatever streamed before this line goes first, as it came.
        applyDeltas()
        guard m["type"]?.string == "event" else { return transcript.apply(m) }
        guard let e = m["event"], let seq = e["seq"]?.int else { return }
        let next = transcript.lastSeq + 1
        guard seq == next || (seq > next && seq <= transcript.outlineBefore) else { return }
        transcript.event(e)
        if transcript.outlineBefore > 0 { return }
        unsaved.append(e)
        scheduleFlush()
    }

    private func applyDeltas() {
        let waiting = deltas
        deltas = []
        for d in waiting { transcript.apply(d) }
    }

    /// The core no longer has what is stored here, as after its data was reset: start over.
    func reset() {
        cache.drop(core: core, session: id)
        unsaved = []
        deltas = []
        transcript = Transcript()
    }

    func flush() {
        guard !unsaved.isEmpty else { return }
        cache.append(core: core, session: id, unsaved)
        unsaved = []
    }

    private func scheduleFlush() {
        guard !flushing else { return }
        flushing = true
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 400_000_000)
            self.flushing = false
            self.flush()
        }
    }
}
