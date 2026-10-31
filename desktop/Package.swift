// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "CleoDesktop",
    platforms: [.macOS(.v13)],
    products: [.executable(name: "CleoDesktop", targets: ["CleoDesktop"])],
    targets: [
        .target(name: "CleoSource"),
        .executableTarget(name: "CleoDesktop", dependencies: ["CleoSource"]),
        .executableTarget(name: "CleoSourceChecks", dependencies: ["CleoSource"], path: "Tests/CleoSourceChecks")
    ]
)
