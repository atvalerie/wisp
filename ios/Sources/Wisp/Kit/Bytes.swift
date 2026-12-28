import Foundation

extension Data {
    /// Lowercase or uppercase hex, two digits a byte. Nil for anything else.
    init?(hex: String) {
        let chars = Array(hex.utf8)
        guard chars.count % 2 == 0 else { return nil }
        var out = Data(capacity: chars.count / 2)
        var at = 0
        while at < chars.count {
            guard let high = Self.nibble(chars[at]), let low = Self.nibble(chars[at + 1]) else { return nil }
            out.append(high << 4 | low)
            at += 2
        }
        self = out
    }

    var hex: String {
        map { String(format: "%02x", $0) }.joined()
    }

    /// Base64 with the URL alphabet and no padding, as tickets carry it.
    init?(base64URL text: String) {
        guard text.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }) else { return nil }
        guard text.count % 4 != 1 else { return nil }
        var plain = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while plain.count % 4 != 0 { plain += "=" }
        guard let data = Data(base64Encoded: plain) else { return nil }
        self = data
    }

    private static func nibble(_ c: UInt8) -> UInt8? {
        switch c {
        case 48...57: return c - 48
        case 97...102: return c - 87
        case 65...70: return c - 55
        default: return nil
        }
    }
}

/// Compares in time that does not depend on where the inputs differ.
func equalBytes(_ a: Data, _ b: Data) -> Bool {
    guard a.count == b.count else { return false }
    var diff: UInt8 = 0
    for (x, y) in zip(a, b) { diff |= x ^ y }
    return diff == 0
}
