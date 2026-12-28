// Noise_XX_25519_ChaChaPoly_SHA256, revision 34, as src/wire/noise.ts runs it on the core.
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif
import Foundation

typealias StaticKey = Curve25519.KeyAgreement.PrivateKey

enum Noise {
    static let protocolName = "Noise_XX_25519_ChaChaPoly_SHA256"
    /// The largest Noise message, ciphertext and tag included.
    static let maxMessage = 65535
    static let tag = 16
    /// The largest payload one transport message carries.
    static let maxPayload = maxMessage - tag
    /// Messages one direction may send before the channel must be dialled again.
    static let maxNonce: UInt64 = 1 << 48
}

struct NoiseError: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

/// One direction's key and counter.
final class CipherState {
    private let key: SymmetricKey?
    private var n: UInt64 = 0

    init(key: Data? = nil) {
        self.key = key.map { SymmetricKey(data: $0) }
    }

    var hasKey: Bool { key != nil }

    private func nonce() throws -> ChaChaPoly.Nonce {
        guard n < Noise.maxNonce else { throw NoiseError("too many messages on one channel: dial again") }
        var bytes = Data(count: 4)
        var counter = n.littleEndian
        bytes.append(Data(bytes: &counter, count: 8))
        return try ChaChaPoly.Nonce(data: bytes)
    }

    func encrypt(ad: Data, _ plaintext: Data) throws -> Data {
        guard let key else { return plaintext }
        let box = try ChaChaPoly.seal(plaintext, using: key, nonce: try nonce(), authenticating: ad)
        n += 1
        return box.ciphertext + box.tag
    }

    func decrypt(ad: Data, _ ciphertext: Data) throws -> Data {
        guard let key else { return ciphertext }
        guard ciphertext.count >= Noise.tag else { throw NoiseError("a message failed its authentication") }
        let body = ciphertext.prefix(ciphertext.count - Noise.tag)
        let tag = ciphertext.suffix(Noise.tag)
        do {
            let box = try ChaChaPoly.SealedBox(nonce: try nonce(), ciphertext: body, tag: tag)
            let out = try ChaChaPoly.open(box, using: key, authenticating: ad)
            n += 1
            return out
        } catch {
            throw NoiseError("a message failed its authentication")
        }
    }
}

private func hmac(_ key: Data, _ data: Data) -> Data {
    Data(HMAC<SHA256>.authenticationCode(for: data, using: SymmetricKey(data: key)))
}

private func hkdf(_ ck: Data, _ ikm: Data) -> (Data, Data) {
    let temp = hmac(ck, ikm)
    let one = hmac(temp, Data([1]))
    let two = hmac(temp, one + Data([2]))
    return (one, two)
}

private func sha256(_ data: Data) -> Data {
    Data(SHA256.hash(data: data))
}

private final class SymmetricState {
    var h: Data
    var ck: Data
    var cipher = CipherState()

    init(prologue: Data) {
        let name = Data(Noise.protocolName.utf8)
        h = name.count <= 32 ? name + Data(count: 32 - name.count) : sha256(name)
        ck = h
        mixHash(prologue)
    }

    func mixHash(_ data: Data) {
        h = sha256(h + data)
    }

    func mixKey(_ ikm: Data) {
        let (next, k) = hkdf(ck, ikm)
        ck = next
        cipher = CipherState(key: k)
    }

    func encryptAndHash(_ plaintext: Data) throws -> Data {
        let c = try cipher.encrypt(ad: h, plaintext)
        mixHash(c)
        return c
    }

    func decryptAndHash(_ ciphertext: Data) throws -> Data {
        let p = try cipher.decrypt(ad: h, ciphertext)
        mixHash(ciphertext)
        return p
    }

    func split() -> (CipherState, CipherState) {
        let (one, two) = hkdf(ck, Data())
        return (CipherState(key: one), CipherState(key: two))
    }
}

/// The XX handshake from the initiator's side, the only side a phone takes.
final class Handshake {
    private enum Token { case e, s, ee, es, se }
    private static let pattern: [[Token]] = [[.e], [.e, .ee, .s, .es], [.s, .se]]

    private let ss: SymmetricState
    private let s: StaticKey
    private var e: Curve25519.KeyAgreement.PrivateKey?
    private var re: Data?
    private(set) var remoteStatic: Data?
    private var step = 0

    /// `ephemeral` is for test vectors only.
    init(staticKey: StaticKey, prologue: Data = Data(), ephemeral: Curve25519.KeyAgreement.PrivateKey? = nil) {
        ss = SymmetricState(prologue: prologue)
        s = staticKey
        e = ephemeral
    }

    var done: Bool { step == Self.pattern.count }

    /// The handshake hash: the same on both sides once done, and unique to this handshake.
    var hash: Data { ss.h }

    private func dh(_ mine: Curve25519.KeyAgreement.PrivateKey?, _ theirs: Data?) throws -> Data {
        guard let mine, let theirs else { throw NoiseError("a key is missing for this step") }
        let key = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: theirs)
        let shared = try mine.sharedSecretFromKeyAgreement(with: key)
        return shared.withUnsafeBytes { Data($0) }
    }

    private func mix(_ token: Token) throws {
        switch token {
        case .ee: ss.mixKey(try dh(e, re))
        case .es: ss.mixKey(try dh(e, remoteStatic))
        case .se: ss.mixKey(try dh(s, re))
        default: break
        }
    }

    func write(_ payload: Data = Data()) throws -> Data {
        guard !done, step % 2 == 0 else { throw NoiseError("not this side's turn to write") }
        var out = Data()
        for token in Self.pattern[step] {
            switch token {
            case .e:
                let key = e ?? Curve25519.KeyAgreement.PrivateKey()
                e = key
                out += key.publicKey.rawRepresentation
                ss.mixHash(key.publicKey.rawRepresentation)
            case .s:
                out += try ss.encryptAndHash(s.publicKey.rawRepresentation)
            default:
                try mix(token)
            }
        }
        out += try ss.encryptAndHash(payload)
        step += 1
        guard out.count <= Noise.maxMessage else { throw NoiseError("a handshake message over 65535 bytes") }
        return out
    }

    func read(_ message: Data) throws -> Data {
        guard !done, step % 2 == 1 else { throw NoiseError("not this side's turn to read") }
        guard message.count <= Noise.maxMessage else { throw NoiseError("a handshake message over 65535 bytes") }
        let bytes = Data(message)
        var at = 0
        func take(_ n: Int) throws -> Data {
            guard at + n <= bytes.count else { throw NoiseError("a handshake message is too short") }
            let part = bytes.subdata(in: at..<(at + n))
            at += n
            return part
        }
        for token in Self.pattern[step] {
            switch token {
            case .e:
                re = try take(32)
                ss.mixHash(re!)
            case .s:
                let size = ss.cipher.hasKey ? 32 + Noise.tag : 32
                remoteStatic = try ss.decryptAndHash(try take(size))
            default:
                try mix(token)
            }
        }
        let payload = try ss.decryptAndHash(bytes.subdata(in: at..<bytes.count))
        step += 1
        return payload
    }

    /// The two transport directions once done: what this side sends with, and what it reads with.
    func split() throws -> (send: CipherState, receive: CipherState) {
        guard done else { throw NoiseError("the handshake is not done") }
        let (one, two) = ss.split()
        return (one, two)
    }
}
