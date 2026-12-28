import SwiftUI
import UIKit

/// Every colour the app paints comes from a named role here, never a literal in a view. The dark
/// values are wisp's default theme (Cinder, src/tui/defaults.ts). The light ones are its daylight pair.
enum Theme {
    struct Pair {
        let light: UInt32
        let dark: UInt32
    }

    static let roles: [String: Pair] = [
        "bg": Pair(light: 0xFAF6F1, dark: 0x1A110C),
        "surface": Pair(light: 0xF1E9E0, dark: 0x2A1A12),
        "raised": Pair(light: 0xFFFFFF, dark: 0x332117),
        "text": Pair(light: 0x2A1A12, dark: 0xF5E6D8),
        "textDim": Pair(light: 0x6F5747, dark: 0xBFA18B),
        "textMute": Pair(light: 0xA08A7A, dark: 0x7D6150),
        "accent": Pair(light: 0xD9691F, dark: 0xF0883E),
        "accent2": Pair(light: 0xB86A2E, dark: 0xFFC58A),
        "onAccent": Pair(light: 0xFFFFFF, dark: 0x1A110C),
        "success": Pair(light: 0x5E8A2E, dark: 0xA9C47A),
        "warn": Pair(light: 0xB7861A, dark: 0xF2C45A),
        "error": Pair(light: 0xC8432E, dark: 0xF0624F),
        "info": Pair(light: 0x3F7F92, dark: 0x8FBCC9),
        "border": Pair(light: 0xE2D6C9, dark: 0x4A3022),
        "bubble": Pair(light: 0xEFE4D8, dark: 0x35231A),
        "code": Pair(light: 0xF4EDE5, dark: 0x22160F),
        "shade": Pair(light: 0x000000, dark: 0x000000),
    ]

    static func color(_ role: String) -> Color {
        let pair = roles[role] ?? roles["text"]!
        return Color(
            UIColor { traits in
                rgb(traits.userInterfaceStyle == .dark ? pair.dark : pair.light)
            })
    }

    private static func rgb(_ hex: UInt32) -> UIColor {
        UIColor(
            red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255,
            alpha: 1)
    }

    static let bg = color("bg")
    static let surface = color("surface")
    static let raised = color("raised")
    static let text = color("text")
    static let textDim = color("textDim")
    static let textMute = color("textMute")
    static let accent = color("accent")
    static let accent2 = color("accent2")
    static let onAccent = color("onAccent")
    static let success = color("success")
    static let warn = color("warn")
    static let error = color("error")
    static let info = color("info")
    static let border = color("border")
    static let bubble = color("bubble")
    static let code = color("code")
    /// Shadows and the dim over the chat while the drawer is open.
    static let shade = color("shade")

    /// Type: the system face, a little larger than default for reading long answers.
    static let body = Font.system(size: 17)
    static let small = Font.system(size: 15)
    static let caption = Font.system(size: 13)
    static let mono = Font.system(size: 13.5, design: .monospaced)
    static let title = Font.system(size: 17, weight: .semibold)

    /// Corner radii and spacing.
    static let bubbleRadius: CGFloat = 20
    static let cardRadius: CGFloat = 16
    static let composerRadius: CGFloat = 26
    static let gutter: CGFloat = 18
}
