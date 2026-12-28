import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

enum SocketEvent {
    case opened
    case frame(Data)
    case text
    /// `reason`: the peer's close reason, when it gave one. `failed`: it never closed cleanly.
    case closed(reason: String?, failed: Bool)
}

/// What a channel needs of a WebSocket: binary frames each way and how it ended.
/// Events arrive on the queue `start` is given, `closed` once and last.
protocol FrameSocket: AnyObject {
    func start(on queue: DispatchQueue, events: @escaping (SocketEvent) -> Void)
    func send(_ frame: Data)
    func close()
}

/// The app's socket. Linux Foundation's lacks WebSockets, so the interop check swaps in its own.
final class URLSessionSocket: NSObject, FrameSocket, URLSessionWebSocketDelegate, @unchecked Sendable {
    private let url: URL
    private let timeout: Double
    private var session: URLSession?
    private var task: URLSessionWebSocketTask?
    private var events: ((SocketEvent) -> Void)?
    private var queue: DispatchQueue?

    init(url: URL, timeout: Double) {
        self.url = url
        self.timeout = timeout
    }

    func start(on queue: DispatchQueue, events: @escaping (SocketEvent) -> Void) {
        self.queue = queue
        self.events = events
        let ops = OperationQueue()
        ops.underlyingQueue = queue
        ops.maxConcurrentOperationCount = 1
        let session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: ops)
        var request = URLRequest(url: url)
        request.timeoutInterval = timeout
        let task = session.webSocketTask(with: request)
        task.maximumMessageSize = Noise.maxMessage + 1024
        self.session = session
        self.task = task
        task.resume()
        receive()
    }

    func send(_ frame: Data) {
        task?.send(.data(frame)) { [weak self] error in
            guard let self, error != nil else { return }
            // One lost frame breaks the nonce sequence, so the channel ends with it.
            self.queue?.async { self.end(reason: nil, failed: true) }
        }
    }

    func close() {
        task?.cancel(with: .normalClosure, reason: nil)
        end(reason: nil, failed: false)
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        events?(.opened)
    }

    func urlSession(
        _ session: URLSession, webSocketTask: URLSessionWebSocketTask,
        didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?
    ) {
        end(reason: reason.flatMap { $0.isEmpty ? nil : String(decoding: $0, as: UTF8.self) }, failed: false)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        end(reason: closeReason(), failed: error != nil)
    }

    private func receive() {
        task?.receive { [weak self] result in
            guard let self else { return }
            switch result {
            case .success(.data(let data)):
                self.events?(.frame(data))
                self.receive()
            case .success:
                self.events?(.text)
                self.receive()
            case .failure:
                self.end(reason: self.closeReason(), failed: self.task?.closeCode == .invalid)
            }
        }
    }

    private func closeReason() -> String? {
        guard let data = task?.closeReason, !data.isEmpty else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    private func end(reason: String?, failed: Bool) {
        guard let events else { return }
        self.events = nil
        events(.closed(reason: reason, failed: failed))
        session?.finishTasksAndInvalidate()
        session = nil
    }
}
