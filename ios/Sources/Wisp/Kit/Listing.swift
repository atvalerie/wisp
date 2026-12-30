import Foundation

/// A session as the core lists it, without its events.
struct SessionInfo: Identifiable, Equatable {
    struct Agent: Equatable {
        var agent: String
        var backend: String
        var state: String
        var waiting: Bool
        var model: String?
        var resolved: String?
        var modelName: String?
        var effort: String?
        var mode: String?
        var profile: String?
        var queued: Int
    }
    var id: String
    var cwd: String
    var title: String
    var createdAt: Double
    var updatedAt: Double
    var agents: [Agent]
    var archived: Bool
    var worker: String?

    init?(_ j: JSON?) {
        guard let j, let id = j["id"]?.string else { return nil }
        self.id = id
        cwd = j["cwd"]?.string ?? ""
        title = j["title"]?.string ?? ""
        createdAt = j["createdAt"]?.double ?? 0
        updatedAt = j["updatedAt"]?.double ?? createdAt
        archived = j["archived"]?.isTrue ?? false
        worker = j["worker"]?.string
        agents = (j["agents"]?.array ?? []).map {
            Agent(
                agent: $0["agent"]?.string ?? "a1", backend: $0["backend"]?.string ?? "claude", state: $0["state"]?.string ?? "idle",
                waiting: $0["waiting"]?.isTrue ?? false, model: $0["model"]?.string, resolved: $0["resolved"]?.string,
                modelName: $0["modelName"]?.string, effort: $0["effort"]?.string, mode: $0["mode"]?.string,
                profile: $0["profile"]?.string, queued: $0["queued"]?.int ?? 0)
        }
    }

    var running: Bool { agents.contains { $0.state == "working" } }
    var waiting: Bool { agents.contains { $0.waiting } }

    /// What changed since an earlier listing that a person would want to hear about.
    func news(since was: SessionInfo) -> String? {
        if waiting && !was.waiting { return "needs you" }
        if was.running && !running && !waiting { return "is done" }
        return nil
    }
}

/// A backend config folder the owner signed into.
struct Profile: Equatable, Identifiable {
    var id: String
    var backend: String
    var label: String?
    var available: Bool
    var gateway: String?
    var organization: String?

    static func list(_ j: JSON?) -> [Profile] {
        (j?.array ?? []).compactMap { p in
            guard let id = p["id"]?.string else { return nil }
            return Profile(
                id: id, backend: p["backend"]?.string ?? "claude", label: p["label"]?.string, available: p["available"]?.isTrue ?? false,
                gateway: p["gateway"]?.string, organization: p["account"]?["organization"]?.string)
        }
    }
}

struct LimitWindow: Equatable, Identifiable {
    var name: String
    var usedPercent: Double
    var resetsAt: Double?
    var id: String { name }

    static func list(_ j: JSON?) -> [LimitWindow] {
        (j?.array ?? []).compactMap { w in
            guard let name = w["name"]?.string else { return nil }
            return LimitWindow(name: name, usedPercent: w["usedPercent"]?.double ?? 0, resetsAt: w["resetsAt"]?.double)
        }
    }
}

struct ModelOption: Equatable, Identifiable {
    var id: String
    var name: String
    var description: String
    var efforts: [String]
    var resolved: String?
    var overflow: Bool
    var note: String?
}

struct ModeOption: Equatable, Identifiable {
    var id: String
    var name: String
    var description: String
}

/// What `agent_options` gives for a session's agent.
struct AgentOptions: Equatable {
    var models: [ModelOption]
    var modes: [ModeOption]
    var profiles: [Profile]

    init(_ j: JSON) {
        models = (j["models"]?.array ?? []).compactMap { m in
            guard let id = m["id"]?.string else { return nil }
            return ModelOption(
                id: id, name: m["name"]?.string ?? id, description: m["description"]?.string ?? "",
                efforts: (m["efforts"]?.array ?? []).compactMap(\.string), resolved: m["resolved"]?.string,
                overflow: m["overflow"]?.isTrue ?? false, note: m["note"]?.string)
        }
        modes = (j["modes"]?.array ?? []).compactMap { m in
            guard let id = m["id"]?.string else { return nil }
            return ModeOption(id: id, name: m["name"]?.string ?? id, description: m["description"]?.string ?? "")
        }
        profiles = Profile.list(j["profiles"])
    }
}

enum Names {
    /// Which agent a backend is. Interface text says the agent's own name only where it matters.
    static func agent(_ backend: String) -> String {
        backend == "codex" ? "Codex" : "Claude"
    }

    /// What a model runs through beside Claude Code on its own sign-in, as "Codex" or "Nexus".
    /// Empty for Claude Code itself, whose model names say whose they are.
    static func provider(backend: String, profile: Profile?) -> String {
        if let g = profile?.gateway { return g == "nexus" ? "Nexus" : g.prefix(1).uppercased() + g.dropFirst() }
        return backend == "codex" ? "Codex" : ""
    }

    /// `claude-opus-4-5-20251101` as `Opus 4.5`, as src/tui/views/parts.ts readableModel.
    static func model(_ id: String) -> String {
        var s = id
        if let slash = s.lastIndex(of: "/") { s = String(s[s.index(after: slash)...]) }
        if s.hasPrefix("claude-") { s = String(s.dropFirst(7)) }
        if let b = s.firstIndex(of: "[") { s = String(s[..<b]) }
        let parts = s.split(separator: "-").map(String.init).filter { !$0.isEmpty && !($0.count == 8 && Int($0) != nil) }
        let words = parts.filter { Int($0) == nil }.map { brands[$0.lowercased()] ?? $0.prefix(1).uppercased() + $0.dropFirst() }
        let version = parts.filter { Int($0) != nil }.joined(separator: ".")
        return (words + (version.isEmpty ? [] : [version])).joined(separator: " ")
    }

    /// Model makers whose names aren't a capital and the rest, as parts.ts BRANDS.
    private static let brands = ["gpt": "GPT", "glm": "GLM", "deepseek": "DeepSeek", "minimax": "MiniMax"]

    /// An account as people know it, as src/client/accounts.ts profileLabel: the config's label,
    /// else the first name in "Ann's Organization", else "acc 1" by position. Never the email.
    static func account(_ profiles: [Profile], _ id: String) -> String {
        guard let at = profiles.firstIndex(where: { $0.id == id }) else { return id }
        let p = profiles[at]
        if let label = p.label, !label.isEmpty { return label }
        if let org = p.organization,
            let m = org.firstMatch(of: #/^\s*(\S+)[^'’]*['’]s?\s+(?:organi[sz]ation|org|workspace|team)\s*$/#.ignoresCase()),
            !m.1.contains("@")
        {
            return String(m.1)
        }
        return "acc \(at + 1)"
    }

    /// The last part of a path, or the path when it has none.
    static func folder(_ path: String) -> String {
        let trimmed = path.hasSuffix("/") && path.count > 1 ? String(path.dropLast()) : path
        return trimmed.split(separator: "/").last.map(String.init) ?? (trimmed.isEmpty ? "/" : trimmed)
    }

    /// A path under `home` as `~/...`.
    static func short(_ path: String, home: String) -> String {
        guard !home.isEmpty, path.hasPrefix(home) else { return path }
        return "~" + path.dropFirst(home.count)
    }
}
