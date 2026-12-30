import Foundation
import Observation

/// Folds a session's events, and the deltas between them, into what the chat shows.
/// A port of src/client/transcript.ts: the two must fold alike.
@Observable
final class Transcript {
    var cwd = ""
    var title = ""
    var worker: String?
    var turns: [Turn] = []
    var agents: [String: AgentView] = [:]
    /// The agent a prompt goes to when it names none.
    var current = "a1"
    var archived = false
    /// The seq of the last event folded, -1 before any.
    private(set) var lastSeq = -1
    /// Turns before this seq came as an outline: a prompt and an end, nothing between (kb/attach-outline.md).
    private(set) var outlineBefore = 0

    /// Turns that came whole, oldest first.
    var whole: [Turn] { turns.filter { $0.seq >= outlineBefore } }

    /// How many turns came as an outline.
    var outlined: Int { turns.count - whole.count }

    @ObservationIgnored private var partial: [String: TextBlock] = [:]
    @ObservationIgnored private var tools: [String: ToolCall] = [:]
    @ObservationIgnored private var questions: [String: Question] = [:]
    @ObservationIgnored private var subagents: [String: Subagent] = [:]
    @ObservationIgnored private var streaming: Set<String> = []
    @ObservationIgnored private var rewound: [Int: [Turn]] = [:]

    /// The agent prompts go to.
    var agent: AgentView? {
        agents[current] ?? agents.values.first
    }

    /// Whether a turn runs now.
    var running: Bool {
        turns.contains { $0.ended == nil } || agents.values.contains { $0.state == "working" }
    }

    /// The question waiting for a person, the oldest first.
    var waiting: Question? {
        for turn in turns where turn.ended == nil {
            if let q = openQuestion(turn.items) { return q }
        }
        return nil
    }

    private func openQuestion(_ items: [Item]) -> Question? {
        for item in items {
            if case .question(let q) = item, !q.answered { return q }
            if let q = openQuestion(item.inner) { return q }
        }
        return nil
    }

    // MARK: updates

    /// An `event`, `delta`, `subagent_progress` or `subagent_context` line.
    func apply(_ m: JSON) {
        switch m["type"]?.string {
        case "event":
            if let e = m["event"] { event(e) }
        case "delta":
            delta(m)
        case "outline":
            outlineBefore = m["before"]?.int ?? 0
        case "subagent_progress":
            if let agent = m["agent"]?.string, let id = m["subagent"]?.string, let live = subagents[key(agent, id)] {
                live.progressTokens = m["usage"]?["tokens"]?.int
            }
        case "subagent_context":
            if let agent = m["agent"]?.string, let id = m["subagent"]?.string, let live = subagents[key(agent, id)],
                let model = m["model"]?.string
            {
                live.model = model
            }
        default:
            break
        }
    }

    private func delta(_ d: JSON) {
        guard let id = d["id"]?.string, let agent = d["agent"]?.string else { return }
        let text = d["text"]?.string ?? ""
        if let item = partial[id] {
            item.text += text
            return
        }
        let parent = d["parent"]?.string
        let sub = d["subagent"]?.string
        guard let turn = open(agent) ?? late(agent: agent, parent: parent, subagent: sub) else { return }
        let item = TextBlock(kind: d["kind"]?.string == "thinking" ? .thinking : .message, id: id, text: text, done: false)
        partial[id] = item
        if sub != nil { streaming.insert(id) }
        put(turn, .text(item), agent: agent, parent: parent, subagent: sub)
    }

    func event(_ e: JSON) {
        guard let type = e["type"]?.string else { return }
        let seq = e["seq"]?.int ?? lastSeq + 1
        lastSeq = max(lastSeq, seq)
        let agentId = e["agent"]?.string
        switch type {
        case "session_created":
            cwd = e["cwd"]?.string ?? ""
            title = e["title"]?.string ?? ""
            worker = e["worker"]?["name"]?.string
            return
        case "session_titled":
            title = e["title"]?.string ?? title
            return
        case "agent_added":
            if let a = agentId { agents[a] = AgentView(backend: e["backend"]?.string ?? "claude") }
            return
        case "agent_addressed":
            if let a = agentId { current = a }
            return
        case "agent_state":
            change(agentId) {
                $0.state = e["state"]?.string ?? $0.state
                $0.message = e["message"]?.string
            }
            return
        case "agent_context":
            change(agentId) { $0.context = (e["usedTokens"]?.int ?? 0, e["windowTokens"]?.int ?? 0) }
            return
        case "agent_model":
            change(agentId) {
                $0.model = e["model"]?.string
                $0.resolved = e["resolved"]?.string
                $0.modelName = e["name"]?.string
            }
            return
        case "agent_effort":
            change(agentId) { $0.effort = e["effort"]?.string }
            return
        case "agent_ultracode":
            change(agentId) { $0.ultracode = e["on"]?.isTrue ?? false }
            return
        case "agent_mode":
            change(agentId) { $0.mode = e["mode"]?.string }
            return
        case "agent_profile":
            change(agentId) { $0.profile = e["profile"]?.string ?? "default" }
            return
        case "prompt_queued":
            change(agentId) {
                $0.queue.append(
                    QueuedPrompt(queued: e["queued"]?.string ?? "", text: e["text"]?.string ?? "", held: e["held"]?.isTrue ?? false))
            }
            return
        case "prompt_released":
            change(agentId) { a in
                a.queue = a.queue.map { var p = $0; if p.queued == e["queued"]?.string { p.held = false }; return p }
            }
            return
        case "prompt_unqueued":
            change(agentId) { a in a.queue.removeAll { $0.queued == e["queued"]?.string } }
            return
        case "prompt_taken":
            change(agentId) { a in a.queue.removeAll { $0.queued == e["queued"]?.string } }
            if let a = agentId, let turn = open(a) {
                turn.items.append(
                    .prompt(TakenPrompt(seq: seq, by: Actor(e["by"]), text: e["text"]?.string ?? "", images: ImageRef.list(e["images"]))))
            }
            return
        case "session_archived":
            archived = e["archived"]?.isTrue ?? false
            return
        case "prompt":
            if let q = e["queued"]?.string { change(agentId) { a in a.queue.removeAll { $0.queued == q } } }
            var turn = Turn(
                seq: seq, agent: agentId ?? current, by: Actor(e["by"]), prompt: e["text"]?.string ?? "",
                images: ImageRef.list(e["images"]), from: e["from"]?["title"]?.string, at: e["at"]?.double ?? 0)
            turn.notice = e["from"]?["notice"]?.bool == true
            turns.append(turn)
            return
        case "answered":
            if let ask = e["ask"]?.string, let q = questions[ask] {
                q.answered = true
                q.answer = e["choice"]?.string
                if let answers = QuestionAnswer.list(e["answers"]) { q.answers = answers }
            }
            return
        // The events from `to` on are hidden: every turn from there ended before the rewind.
        case "rewound":
            let to = e["to"]?.int ?? 0
            if let from = turns.firstIndex(where: { $0.seq >= to }) {
                rewound[seq] = Array(turns[from...])
                turns.removeSubrange(from...)
            }
            recount()
            return
        case "rewind_undone":
            let back = rewound.removeValue(forKey: e["rewound"]?.int ?? -1) ?? []
            turns = (turns + back).sorted { $0.seq < $1.seq }
            recount()
            return
        default:
            break
        }
        guard let agent = agentId else { return }
        let parent = e["parent"]?.string
        let sub = e["subagent"]?.string
        guard let turn = open(agent) ?? late(agent: agent, parent: parent, subagent: sub) else { return }
        switch type {
        case "thinking", "message":
            let id = e["id"]?.string ?? ""
            streaming.remove(id)
            if let p = partial.removeValue(forKey: id) {
                // The same object moves to where the finished text goes, so its row keeps its identity.
                remove(&turn.items, p)
                p.text = e["text"]?.string ?? p.text
                p.done = true
                put(turn, .text(p), agent: agent, parent: parent, subagent: sub)
                return
            }
            let block = TextBlock(
                kind: type == "thinking" ? .thinking : .message, id: id, text: e["text"]?.string ?? "", done: true,
                plain: e["plain"]?.isTrue ?? false)
            put(turn, .text(block), agent: agent, parent: parent, subagent: sub)
        case "tool_call":
            let tool = ToolCall(
                call: e["call"]?.string ?? "", name: e["name"]?.string ?? "", title: e["title"]?.string ?? "", input: e["input"] ?? .null)
            tools[tool.call] = tool
            put(turn, .tool(tool), agent: agent, parent: parent, subagent: sub)
        case "tool_result":
            if let call = e["call"]?.string, let tool = tools[call] {
                var denied: String?? = nil
                if let d = e["denied"] { denied = .some(d["reason"]?.string) }
                tool.result = ToolResult(
                    ok: e["ok"]?.isTrue ?? false, text: e["text"]?.string ?? "", images: ImageRef.list(e["images"]), denied: denied,
                    change: FileChange(e["change"]))
            }
        case "asked":
            let q = Question(
                ask: e["ask"]?.string ?? "", call: e["call"]?.string ?? "", title: e["title"]?.string ?? "",
                choices: Choice.list(e["choices"]), questions: AskQuestion.list(e["questions"]))
            if let sub {
                q.subagent = sub
                _ = subagent(turn, agent, sub)
            }
            questions[q.ask] = q
            turn.items.append(.question(q))
        case "subagent_started":
            guard let sid = sub else { return }
            let s = subagent(turn, agent, sid)
            s.known = true
            s.started = e["at"]?.double
            s.description = e["description"]?.string ?? ""
            s.type = e["kind"]?.string
            if let m = e["model"]?.string { s.model = m }
            s.background = e["background"]?.isTrue ?? false
            if let call = e["call"]?.string {
                s.call = call
                if let asked = tools[call]?.input["prompt"]?.string, !asked.isEmpty { s.prompt = asked }
            }
            let home = self.home(turn, agent, call: e["call"]?.string, parent: e["parent"]?.string)
            if !home.items.contains(where: { $0.object === s }) {
                _ = remove(&turn.items, s)
                home.append(.subagent(s))
            }
        case "subagent_model":
            if let sid = sub { subagent(turn, agent, sid).model = e["model"]?.string }
        case "subagent_ended":
            guard let sid = sub else { return }
            let s = subagent(turn, agent, sid)
            s.ended = Subagent.Ended(outcome: e["outcome"]?.string ?? "completed", message: e["message"]?.string, summary: e["summary"]?.string)
            if let m = e["model"]?.string { s.model = m }
            for (id, p) in partial where streaming.contains(id) {
                if remove(&s.items, p) { partial.removeValue(forKey: id) }
            }
        case "cancel_requested":
            turn.cancelRequested = true
        case "turn_ended":
            for (id, p) in partial where !streaming.contains(id) {
                if remove(&turn.items, p) { partial.removeValue(forKey: id) }
            }
            let usage = e["usage"].map { Usage($0) }
            turn.ended = Turn.Ended(reason: e["reason"]?.string ?? "completed", message: e["message"]?.string, usage: usage, at: e["at"]?.double ?? 0)
            if let p = e["profile"]?.string { turn.profile = p }
            if let usage { change(agent) { $0.usage = $0.usage + usage } }
        default:
            break
        }
    }

    // MARK: helpers

    private func change(_ agent: String?, _ edit: (inout AgentView) -> Void) {
        guard let agent, var view = agents[agent] else { return }
        edit(&view)
        agents[agent] = view
    }

    private func recount() {
        for (id, var a) in agents {
            a.usage = Usage()
            agents[id] = a
        }
        for turn in turns {
            if let u = turn.ended?.usage { change(turn.agent) { $0.usage = $0.usage + u } }
        }
    }

    private func open(_ agent: String) -> Turn? {
        guard let turn = turns.last(where: { $0.agent == agent }), turn.ended == nil else { return nil }
        return turn
    }

    /// The turn holding a late event's subagent or tool: a background subagent can speak after its turn ended.
    private func late(agent: String, parent: String?, subagent sub: String?) -> Turn? {
        let held: AnyObject? = sub.flatMap { subagents[key(agent, $0)] } ?? parent.flatMap { tools[$0] }
        if let held { return turns.last { $0.agent == agent && holds($0.items, held) } }
        return sub == nil ? nil : turns.last { $0.agent == agent }
    }

    private func holds(_ items: [Item], _ target: AnyObject) -> Bool {
        items.contains { $0.object === target || holds($0.inner, target) }
    }

    private func put(_ turn: Turn, _ item: Item, agent: String, parent: String?, subagent sub: String?) {
        if let sub {
            subagent(turn, agent, sub, call: parent).items.append(item)
            return
        }
        if let parent, let tool = tools[parent] {
            tool.children.append(item)
        } else {
            turn.items.append(item)
        }
    }

    /// The subagent by id. One not started yet is made in place, under the call named if there is one.
    private func subagent(_ turn: Turn, _ agent: String, _ id: String, call: String? = nil) -> Subagent {
        if let s = subagents[key(agent, id)] { return s }
        let s = Subagent(id: id)
        subagents[key(agent, id)] = s
        home(turn, agent, call: call, parent: nil).append(.subagent(s))
        return s
    }

    /// Where a subagent's row goes: under its Agent call, under its parent subagent, or in the turn.
    private func home(_ turn: Turn, _ agent: String, call: String?, parent: String?) -> Home {
        if let call, let tool = tools[call] { return Home(tool: tool) }
        if let parent, let up = subagents[key(agent, parent)] { return Home(subagent: up) }
        return Home(turn: turn)
    }

    private struct Home {
        var tool: ToolCall?
        var subagent: Subagent?
        var turn: Turn?

        var items: [Item] {
            tool?.children ?? subagent?.items ?? turn?.items ?? []
        }

        func append(_ item: Item) {
            if let tool { tool.children.append(item) } else if let subagent { subagent.items.append(item) } else { turn?.items.append(item) }
        }
    }

    @discardableResult
    private func remove(_ items: inout [Item], _ target: AnyObject) -> Bool {
        if let at = items.firstIndex(where: { $0.object === target }) {
            items.remove(at: at)
            return true
        }
        for item in items {
            switch item {
            case .tool(let t):
                if remove(&t.children, target) { return true }
            case .subagent(let s):
                if remove(&s.items, target) { return true }
            default:
                break
            }
        }
        return false
    }

    private func key(_ agent: String, _ id: String) -> String {
        "\(agent)\u{0}\(id)"
    }
}
