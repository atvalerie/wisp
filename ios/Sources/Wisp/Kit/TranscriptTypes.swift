import Foundation
import Observation

/// Who did something: a person (with the device they used), an agent, or the core.
struct Actor: Equatable {
    var kind: String
    var name: String?
    var device: String?

    init(_ j: JSON?) {
        kind = j?["kind"]?.string ?? "core"
        name = j?["name"]?.string
        device = j?["device"]?["name"]?.string
    }
}

struct ImageRef: Equatable, Hashable {
    var path: String
    var mime: String
    var width: Int?
    var height: Int?

    static func list(_ j: JSON?) -> [ImageRef] {
        (j?.array ?? []).compactMap { i in
            guard let path = i["path"]?.string else { return nil }
            return ImageRef(path: path, mime: i["mime"]?.string ?? "image/png", width: i["width"]?.int, height: i["height"]?.int)
        }
    }
}

struct Choice: Equatable, Identifiable {
    enum Kind: String { case allow, allowAlways = "allow_always", reject }
    var id: String
    var label: String
    var kind: Kind

    static func list(_ j: JSON?) -> [Choice] {
        (j?.array ?? []).compactMap { c in
            guard let id = c["id"]?.string else { return nil }
            return Choice(id: id, label: c["label"]?.string ?? id, kind: Kind(rawValue: c["kind"]?.string ?? "") ?? .allow)
        }
    }
}

/// A question the agent asks a person, as Claude Code's AskUserQuestion gives it.
struct AskQuestion: Equatable {
    struct Option: Equatable, Hashable {
        var label: String
        var description: String
    }
    var question: String
    var header: String
    var options: [Option]
    var multiSelect: Bool

    static func list(_ j: JSON?) -> [AskQuestion]? {
        guard let a = j?.array else { return nil }
        return a.map { q in
            AskQuestion(
                question: q["question"]?.string ?? "",
                header: q["header"]?.string ?? "",
                options: (q["options"]?.array ?? []).map {
                    Option(label: $0["label"]?.string ?? "", description: $0["description"]?.string ?? "")
                },
                multiSelect: q["multiSelect"]?.isTrue ?? false)
        }
    }
}

/// The answer to one question: the labels picked, and any answer typed instead or as well.
struct QuestionAnswer: Equatable {
    var picked: [String]
    var other: String?

    var json: JSON {
        var o: [String: JSON] = ["picked": .array(picked.map { JSON($0) })]
        if let other, !other.isEmpty { o["other"] = JSON(other) }
        return .object(o)
    }

    static func list(_ j: JSON?) -> [QuestionAnswer]? {
        j?.array?.map { QuestionAnswer(picked: ($0["picked"]?.array ?? []).compactMap(\.string), other: $0["other"]?.string) }
    }
}

struct Hunk: Equatable {
    var oldStart: Int
    var newStart: Int
    var lines: [String]
}

struct FileChange: Equatable {
    var path: String
    var added: Int
    var removed: Int
    var hunks: [Hunk]

    init?(_ j: JSON?) {
        guard let j, let path = j["path"]?.string else { return nil }
        self.path = path
        added = j["added"]?.int ?? 0
        removed = j["removed"]?.int ?? 0
        hunks = (j["hunks"]?.array ?? []).map {
            Hunk(oldStart: $0["oldStart"]?.int ?? 0, newStart: $0["newStart"]?.int ?? 0, lines: ($0["lines"]?.array ?? []).compactMap(\.string))
        }
    }
}

struct Usage: Equatable {
    var input = 0
    var output = 0
    var cacheRead = 0
    var cacheWrite = 0
    var costUsd = 0.0
    var durationMs = 0

    init() {}

    init(_ j: JSON) {
        input = j["input"]?.int ?? 0
        output = j["output"]?.int ?? 0
        cacheRead = j["cacheRead"]?.int ?? 0
        cacheWrite = j["cacheWrite"]?.int ?? 0
        costUsd = j["costUsd"]?.double ?? 0
        durationMs = j["durationMs"]?.int ?? 0
    }

    static func + (a: Usage, b: Usage) -> Usage {
        var u = Usage()
        u.input = a.input + b.input
        u.output = a.output + b.output
        u.cacheRead = a.cacheRead + b.cacheRead
        u.cacheWrite = a.cacheWrite + b.cacheWrite
        u.costUsd = a.costUsd + b.costUsd
        u.durationMs = a.durationMs + b.durationMs
        return u
    }
}

struct ToolResult: Equatable {
    var ok: Bool
    var text: String
    var images: [ImageRef]
    /// Refused by a rule or mode without asking a person, with the reason when given.
    var denied: String??
    var change: FileChange?
}

@Observable
final class TextBlock {
    enum Kind { case message, thinking }
    let kind: Kind
    let id: String
    var text: String
    var done: Bool
    /// Not markdown, such as a slash command's output.
    let plain: Bool

    init(kind: Kind, id: String, text: String, done: Bool, plain: Bool = false) {
        self.kind = kind
        self.id = id
        self.text = text
        self.done = done
        self.plain = plain
    }
}

@Observable
final class ToolCall {
    let call: String
    let name: String
    let title: String
    let input: JSON
    var result: ToolResult?
    var children: [Item] = []

    init(call: String, name: String, title: String, input: JSON) {
        self.call = call
        self.name = name
        self.title = title
        self.input = input
    }
}

@Observable
final class Question {
    let ask: String
    let call: String
    let title: String
    let choices: [Choice]
    /// The agent's own questions, answered with `answers` rather than a choice.
    let questions: [AskQuestion]?
    var subagent: String?
    var answered = false
    /// Nil once answered: the question was withdrawn, as when the turn was cancelled.
    var answer: String?
    var answers: [QuestionAnswer]?

    init(ask: String, call: String, title: String, choices: [Choice], questions: [AskQuestion]?) {
        self.ask = ask
        self.call = call
        self.title = title
        self.choices = choices
        self.questions = questions
    }
}

@Observable
final class Subagent {
    struct Ended: Equatable {
        var outcome: String
        var message: String?
        var summary: String?
    }
    let id: String
    var known = false
    var description = ""
    var type: String?
    var background = false
    var call: String?
    var prompt: String?
    var started: Double?
    var model: String?
    var progressTokens: Int?
    var items: [Item] = []
    var ended: Ended?

    init(id: String) {
        self.id = id
    }
}

/// A queued prompt the agent took during its turn, where it took it.
struct TakenPrompt: Equatable {
    var seq: Int
    var by: Actor
    var text: String
    var images: [ImageRef]
}

enum Item: Identifiable {
    case text(TextBlock)
    case tool(ToolCall)
    case question(Question)
    case subagent(Subagent)
    case prompt(TakenPrompt)

    enum ID: Hashable {
        case object(ObjectIdentifier)
        case seq(Int)
    }

    var id: ID {
        switch self {
        case .text(let t): return .object(ObjectIdentifier(t))
        case .tool(let t): return .object(ObjectIdentifier(t))
        case .question(let q): return .object(ObjectIdentifier(q))
        case .subagent(let s): return .object(ObjectIdentifier(s))
        case .prompt(let p): return .seq(p.seq)
        }
    }

    var object: AnyObject? {
        switch self {
        case .text(let t): return t
        case .tool(let t): return t
        case .question(let q): return q
        case .subagent(let s): return s
        case .prompt: return nil
        }
    }

    var inner: [Item] {
        switch self {
        case .tool(let t): return t.children
        case .subagent(let s): return s.items
        default: return []
        }
    }
}

@Observable
final class Turn: Identifiable {
    struct Ended: Equatable {
        var reason: String
        var message: String?
        var usage: Usage?
        var at: Double
    }
    let seq: Int
    let agent: String
    let by: Actor
    let prompt: String
    let images: [ImageRef]
    /// Another session's agent sent the prompt, or wisp did with news about that session (`notice`).
    let from: String?
    var notice = false
    let at: Double
    var items: [Item] = []
    var cancelRequested = false
    var ended: Ended?
    var profile: String?
    var id: Int { seq }

    init(seq: Int, agent: String, by: Actor, prompt: String, images: [ImageRef], from: String?, at: Double) {
        self.seq = seq
        self.agent = agent
        self.by = by
        self.prompt = prompt
        self.images = images
        self.from = from
        self.at = at
    }
}

struct QueuedPrompt: Equatable, Identifiable {
    var queued: String
    var text: String
    var held: Bool
    var id: String { queued }
}

struct AgentView: Equatable {
    var backend: String
    var state = "idle"
    var message: String?
    var model: String?
    var resolved: String?
    var modelName: String?
    var effort: String?
    var ultracode = false
    var mode: String?
    var profile = "default"
    var context: (used: Int, window: Int)?
    var usage = Usage()
    var queue: [QueuedPrompt] = []

    static func == (a: AgentView, b: AgentView) -> Bool {
        a.backend == b.backend && a.state == b.state && a.message == b.message && a.model == b.model
            && a.resolved == b.resolved && a.modelName == b.modelName && a.effort == b.effort && a.ultracode == b.ultracode
            && a.mode == b.mode && a.profile == b.profile && a.context?.used == b.context?.used
            && a.context?.window == b.context?.window && a.usage == b.usage && a.queue == b.queue
    }
}
