import SwiftUI

@main
@MainActor
struct StillunoApp: App {
    @State private var filter = FilterController()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            HomeView(filter: filter)
                .task { await filter.start() }
                .onChange(of: scenePhase) { _, phase in
                    if phase == .active { Task { await filter.foreground() } }
                }
        }
    }
}
