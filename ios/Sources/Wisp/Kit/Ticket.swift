#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif
import Foundation

/// A one-use pairing ticket: `wisp1:` then base64url of id (8), secret (16), core key (32), then
/// each address after its length byte. As src/wire/pairing.ts encodes it.
struct Ticket: Equatable {
    static let prefix = "wisp1:"

    let text: String
    let id: Data
    let secret: Data
    let coreKey: Data
    let addresses: [String]

    init?(_ raw: String) {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.hasPrefix(Self.prefix), let bytes = Data(base64URL: String(text.dropFirst(Self.prefix.count))) else {
            return nil
        }
        let b = [UInt8](bytes)
        guard b.count >= 56 else { return nil }
        var addresses: [String] = []
        var at = 56
        while at < b.count {
            let length = Int(b[at])
            guard at + 1 + length <= b.count else { return nil }
            addresses.append(String(decoding: b[(at + 1)..<(at + 1 + length)], as: UTF8.self))
            at += 1 + length
        }
        self.text = text
        id = Data(b[0..<8])
        secret = Data(b[8..<24])
        coreKey = Data(b[24..<56])
        self.addresses = addresses
    }

    /// A ticket on its own, or inside a link as `https://relay/#wisp1:...`, as a QR code carries it.
    static func find(in text: String) -> Ticket? {
        var t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if let hash = t.firstIndex(of: "#") { t = String(t[t.index(after: hash)...]) }
        t = t.removingPercentEncoding ?? t
        for tag in ["ticket=", "pair="] where t.hasPrefix(tag) { t = String(t.dropFirst(tag.count)) }
        return Ticket(t)
    }
}

enum Pairing {
    /// Bytes of each side's pairing nonce.
    static let nonceBytes = 32

    /// A device's short id: the first 12 bytes of the SHA-256 of its static public key, in hex.
    static func deviceId(_ publicKey: Data) -> String {
        Data(SHA256.hash(data: publicKey)).prefix(12).hex
    }

    /// What the device sends first in code pairing: a hash that binds it to its nonce unseen.
    static func commit(_ nonce: Data) -> Data {
        Data(SHA256.hash(data: label("wisp pairing commit") + nonce))
    }

    /// Eight digits both sides show in code pairing, from the handshake hash and both nonces.
    static func code(hash: Data, deviceNonce: Data, coreNonce: Data, digits: Int = 8) -> String {
        let bytes = [UInt8](SHA256.hash(data: label("wisp pairing code") + hash + deviceNonce + coreNonce))
        var n: UInt64 = 0
        for i in 0..<6 { n = n * 256 + UInt64(bytes[i]) }
        var mod: UInt64 = 1
        for _ in 0..<digits { mod *= 10 }
        let s = String(n % mod)
        return String(repeating: "0", count: max(0, digits - s.count)) + s
    }

    /// A code in groups for reading aloud: fours when it splits evenly, else threes.
    static func grouped(_ code: String) -> String {
        let size = code.count % 4 == 0 ? 4 : 3
        var out = ""
        for (i, c) in code.enumerated() {
            if i > 0 && i % size == 0 { out += " " }
            out.append(c)
        }
        return out
    }

    private static func label(_ text: String) -> Data {
        Data((text + "\0").utf8)
    }
}
