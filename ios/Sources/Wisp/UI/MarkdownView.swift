import SwiftUI
import UIKit

/// An answer drawn the way the Claude and ChatGPT apps draw one: no bubble, roomy body text,
/// code in its own card with a copy button.
struct MarkdownView: View {
    let text: String
    var font: Font = Theme.body
    var color: Color = Theme.text

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(Array(Markdown.blocks(text).enumerated()), id: \.offset) { _, block in
                blockView(block)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private func blockView(_ block: MarkdownBlock) -> some View {
        switch block {
        case .heading(let level, let text):
            Inline(text: text, font: .system(size: level == 1 ? 22 : level == 2 ? 20 : 18, weight: .semibold), color: color)
                .padding(.top, level <= 2 ? 6 : 2)
        case .paragraph(let text):
            Inline(text: text, font: font, color: color)
        case .code(let language, let text):
            CodeBlock(language: language, text: text)
        case .list(let items):
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        marker(item)
                        Inline(text: item.text, font: font, color: color)
                    }
                    .padding(.leading, CGFloat(item.depth) * 18)
                }
            }
        case .quote(let text):
            HStack(spacing: 12) {
                Capsule().fill(Theme.border).frame(width: 3)
                Inline(text: text, font: font, color: Theme.textDim)
            }
            .fixedSize(horizontal: false, vertical: true)
        case .table(let header, let rows):
            TableBlock(header: header, rows: rows)
        case .rule:
            Rectangle().fill(Theme.border).frame(height: 1).padding(.vertical, 4)
        }
    }

    @ViewBuilder
    private func marker(_ item: MarkdownBlock.ListItem) -> some View {
        if let checked = item.checked {
            Image(systemName: checked ? "checkmark.square.fill" : "square")
                .foregroundStyle(checked ? Theme.accent : Theme.textMute)
                .font(.system(size: 15))
        } else if let number = item.number {
            Text(number).font(font.monospacedDigit()).foregroundStyle(Theme.textDim)
        } else {
            Text(item.depth == 0 ? "\u{2022}" : "\u{25E6}").font(font).foregroundStyle(Theme.textDim)
        }
    }
}

/// One run of inline markdown: bold, italics, `code` and links.
struct Inline: View {
    let text: String
    let font: Font
    let color: Color

    var body: some View {
        Text(Self.styled(text))
            .font(font)
            .foregroundStyle(color)
            .lineSpacing(4)
            .tint(Theme.accent)
            .fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled)
    }

    private final class Styled {
        let text: AttributedString
        init(_ text: AttributedString) { self.text = text }
    }
    private static let kept: NSCache<NSString, Styled> = {
        let c = NSCache<NSString, Styled>()
        c.countLimit = 2000
        return c
    }()

    static func styled(_ text: String) -> AttributedString {
        if let hit = kept.object(forKey: text as NSString) { return hit.text }
        let out = parse(text)
        kept.setObject(Styled(out), forKey: text as NSString)
        return out
    }

    private static func parse(_ text: String) -> AttributedString {
        let options = AttributedString.MarkdownParsingOptions(
            interpretedSyntax: .inlineOnlyPreservingWhitespace, failurePolicy: .returnPartiallyParsedIfPossible)
        var out = (try? AttributedString(markdown: text, options: options)) ?? AttributedString(text)
        for run in out.runs where run.inlinePresentationIntent?.contains(.code) == true {
            out[run.range].font = Theme.mono
            out[run.range].foregroundColor = Theme.accent2
            out[run.range].backgroundColor = Theme.code
        }
        return out
    }
}

struct CodeBlock: View {
    let language: String
    let text: String
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(language.isEmpty ? "code" : language)
                    .font(Theme.caption)
                    .foregroundStyle(Theme.textMute)
                Spacer()
                Button {
                    UIPasteboard.general.string = text
                    copied = true
                    Task {
                        try? await Task.sleep(nanoseconds: 1_500_000_000)
                        copied = false
                    }
                } label: {
                    Label(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc")
                        .font(Theme.caption)
                        .foregroundStyle(Theme.textDim)
                }
                .sensoryFeedback(.success, trigger: copied) { _, now in now }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            ScrollView(.horizontal, showsIndicators: false) {
                Text(text)
                    .font(Theme.mono)
                    .foregroundStyle(Theme.text)
                    .textSelection(.enabled)
                    .padding(.horizontal, 14)
                    .padding(.bottom, 12)
                    .fixedSize(horizontal: true, vertical: false)
            }
        }
        .background(Theme.code, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Theme.border.opacity(0.6), lineWidth: 0.5))
    }
}

private struct TableBlock: View {
    let header: [String]
    let rows: [[String]]

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 8) {
                GridRow {
                    ForEach(Array(header.enumerated()), id: \.offset) { _, cell in
                        Inline(text: cell, font: Theme.small.weight(.semibold), color: Theme.text)
                    }
                }
                Divider().overlay(Theme.border)
                ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                    GridRow {
                        ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
                            Inline(text: cell, font: Theme.small, color: Theme.text)
                        }
                    }
                }
            }
            .padding(12)
        }
        .background(Theme.surface.opacity(0.5), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}
