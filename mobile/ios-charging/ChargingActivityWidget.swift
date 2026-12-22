import ActivityKit
import SwiftUI
import WidgetKit

/**
 * Live Activity layout for charging status.
 * Add this file to the widget extension target only.
 */
@available(iOS 16.2, *)
struct ChargingActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: ChargingActivityAttributes.self) { context in
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    Image(systemName: "bolt.car.fill")
                        .foregroundStyle(.green)
                    Text(context.state.title)
                        .font(.headline)
                    Spacer()
                    if let soc = context.state.socPercent {
                        Text("\(soc)%")
                            .font(.system(.headline, design: .rounded))
                            .monospacedDigit()
                    }
                }
                Text(context.state.body)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                if let soc = context.state.socPercent {
                    ProgressView(value: Double(max(0, min(100, soc))), total: 100)
                        .tint(.green)
                }
            }
            .padding(14)
            .activityBackgroundTint(Color.black.opacity(0.55))
            .activitySystemActionForegroundColor(.white)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Label(context.state.title, systemImage: "bolt.car.fill")
                        .font(.caption)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    if let soc = context.state.socPercent {
                        Text("\(soc)%")
                            .font(.headline)
                            .monospacedDigit()
                    }
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text(context.state.body)
                        .font(.caption2)
                        .lineLimit(1)
                }
            } compactLeading: {
                Image(systemName: "bolt.car.fill")
                    .foregroundStyle(.green)
            } compactTrailing: {
                if let soc = context.state.socPercent {
                    Text("\(soc)%")
                        .font(.caption2)
                        .monospacedDigit()
                }
            } minimal: {
                Image(systemName: "bolt.car.fill")
                    .foregroundStyle(.green)
            }
        }
    }
}

@main
struct ChargingWidgetBundle: WidgetBundle {
    var body: some Widget {
        ChargingActivityWidget()
    }
}
