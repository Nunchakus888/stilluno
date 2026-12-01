// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "StillunoCore",
    platforms: [.iOS("26.0"), .macOS(.v13)],
    products: [.library(name: "StillunoCore", targets: ["StillunoCore"])],
    targets: [
        .target(name: "StillunoCore"),
        .testTarget(name: "StillunoCoreTests", dependencies: ["StillunoCore"])
    ]
)
