// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "Wisp",
    platforms: [
        .iOS(.v18),
        .macOS(.v15),
    ],
    products: [
        // xtool builds the app from the package's one library product.
        .library(name: "Wisp", targets: ["Wisp"])
    ],
    targets: [
        .target(
            name: "Wisp",
            swiftSettings: [.swiftLanguageMode(.v5)]
        )
    ]
)
