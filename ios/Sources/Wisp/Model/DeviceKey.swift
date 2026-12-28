import CryptoKit
import Foundation
import Security

/// This phone's one static key, made on first use and kept in the Keychain, never in a file
/// another app or a backup could read.
enum DeviceKey {
    private static let account = "device.key"
    private static let service = "eu.wavedash.wisp"

    static func load() -> StaticKey {
        if let raw = read(), let key = try? StaticKey(rawRepresentation: raw) { return key }
        let made = StaticKey()
        write(made.rawRepresentation)
        return made
    }

    private static func read() -> Data? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var out: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess else { return nil }
        return out as? Data
    }

    private static func write(_ data: Data) {
        let item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(item as CFDictionary)
        var add = item
        add[kSecValueData as String] = data
        // Reachable after the first unlock, so a reconnect in the background still works.
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(add as CFDictionary, nil)
    }
}
