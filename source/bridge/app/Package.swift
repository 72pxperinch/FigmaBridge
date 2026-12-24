// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "FigmaBridge",
    platforms: [.macOS(.v14)],
    targets: [
        .executableTarget(name: "FigmaBridge", path: "Sources/FigmaBridge")
    ]
)
