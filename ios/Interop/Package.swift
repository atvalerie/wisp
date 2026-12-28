// swift-tools-version: 6.0
// Builds the app's Kit sources (Sources/Wisp/Kit, linked in) on Linux against swift-crypto, the
// same API as CryptoKit, to run them against a real core. See ios/README.md.
import PackageDescription

let package = Package(
    name: "Interop",
    platforms: [.macOS(.v14)],
    dependencies: [.package(url: "https://github.com/apple/swift-crypto.git", from: "3.0.0")],
    targets: [
        .executableTarget(
            name: "interop",
            dependencies: [.product(name: "Crypto", package: "swift-crypto")],
            swiftSettings: [.swiftLanguageMode(.v5)]
        )
    ]
)
