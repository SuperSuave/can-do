import AppIntents
import SwiftUI
import WidgetKit

@available(iOS 16.0, *)
struct CanDoTimelineEntry: TimelineEntry {
    let date: Date
    let snapshot: CanDoQuickSnapshot
}

@available(iOS 16.0, *)
struct CanDoTimelineProvider: TimelineProvider {
    func placeholder(in context: Context) -> CanDoTimelineEntry {
        CanDoTimelineEntry(date: Date(), snapshot: .placeholder)
    }

    func getSnapshot(in context: Context, completion: @escaping (CanDoTimelineEntry) -> Void) {
        completion(CanDoTimelineEntry(date: Date(), snapshot: CanDoSharedStore.shared.loadSnapshot()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<CanDoTimelineEntry>) -> Void) {
        let entry = CanDoTimelineEntry(date: Date(), snapshot: CanDoSharedStore.shared.loadSnapshot())
        let next = Calendar.current.date(byAdding: .minute, value: 30, to: Date()) ?? Date().addingTimeInterval(1800)
        completion(Timeline(entries: [entry], policy: .after(next)))
    }
}

@available(iOS 16.0, *)
struct CanDoWidgetView: View {
    @Environment(\.widgetFamily) var family
    let entry: CanDoTimelineEntry

    var body: some View {
        switch family {
        case .accessoryCircular:
            VStack(spacing: 2) {
                Image(systemName: entry.snapshot.isLocked ? "lock.fill" : "lock.open.fill")
                    .font(.caption)
                Text(entry.snapshot.socText)
                    .font(.caption2.bold())
            }
            .widgetURL(URL(string: "io.cando.companion://quick-action?action=toggle_lock"))

        case .accessoryInline:
            Label(
                "\(entry.snapshot.socText) · \(entry.snapshot.isLocked ? "Locked" : "Unlocked")",
                systemImage: entry.snapshot.climateActive ? "snowflake" : "car.fill"
            )

        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 2) {
                Text("\(entry.snapshot.vehicleTitle) · \(entry.snapshot.socText)")
                    .font(.caption.bold())
                    .lineLimit(1)
                Text("\(entry.snapshot.isLocked ? "Locked" : "Unlocked") · \(entry.snapshot.climateActive ? "Climate On" : "Climate Off")")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            .widgetURL(URL(string: "io.cando.companion://quick-action?action=toggle_climate"))

        case .systemSmall:
            smallHomeView

        default:
            mediumHomeView
        }
    }

    private var smallHomeView: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(entry.snapshot.vehicleTitle)
                    .font(.caption.bold())
                    .lineLimit(1)
                Spacer()
                Text(entry.snapshot.socText)
                    .font(.caption2.bold())
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(Color.green.opacity(0.2), in: Capsule())
            }
            Spacer()
            HStack(spacing: 6) {
                actionTile(label: "Lock", icon: "lock.fill", active: entry.snapshot.isLocked, intent: LockVehicleIntent())
                actionTile(label: "Climate", icon: "snowflake", active: entry.snapshot.climateActive, intent: ToggleClimateIntent())
            }
        }
        .padding(12)
    }

    private var mediumHomeView: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(entry.snapshot.vehicleTitle)
                    .font(.subheadline.bold())
                    .lineLimit(1)
                Text(entry.snapshot.socText)
                    .font(.caption2.bold())
                    .padding(.horizontal, 8)
                    .padding(.vertical, 2)
                    .background(Color.green.opacity(0.22), in: Capsule())
                Spacer()
                if #available(iOS 17.0, *) {
                    Button(intent: RefreshVehicleStatusIntent()) {
                        Image(systemName: "arrow.clockwise")
                            .font(.caption.bold())
                    }
                    .buttonStyle(.plain)
                }
            }
            Text("\(entry.snapshot.isLocked ? "Locked" : "Unlocked") · \(entry.snapshot.climateActive ? "Climate \(entry.snapshot.formattedClimateTemp)" : "Climate Off")\(entry.snapshot.preconActive ? " · Precon On" : "")")
                .font(.caption2)
                .foregroundStyle(.secondary)
                .lineLimit(1)
            HStack(spacing: 8) {
                actionTile(label: "Lock", icon: "lock.fill", active: false, intent: LockVehicleIntent())
                actionTile(label: "Unlock", icon: "lock.open.fill", active: false, intent: UnlockVehicleIntent())
                actionTile(label: "Climate", icon: "snowflake", active: entry.snapshot.climateActive, intent: ToggleClimateIntent())
                actionTile(label: "Precon", icon: "flame.fill", active: entry.snapshot.preconActive, intent: TogglePreconditioningIntent())
            }
        }
        .padding(12)
    }

    @ViewBuilder
    private func actionTile<I: AppIntent>(label: String, icon: String, active: Bool, intent: I) -> some View {
        if #available(iOS 17.0, *) {
            Button(intent: intent) {
                VStack(spacing: 4) {
                    Image(systemName: icon).font(.callout)
                    Text(label).font(.caption2.bold()).lineLimit(1)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .padding(.vertical, 8)
                .background(active ? Color.accentColor.opacity(0.35) : Color.secondary.opacity(0.16), in: RoundedRectangle(cornerRadius: 12))
            }
            .buttonStyle(.plain)
        } else {
            VStack(spacing: 4) {
                Image(systemName: icon).font(.callout)
                Text(label).font(.caption2.bold()).lineLimit(1)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .padding(.vertical, 8)
            .background(active ? Color.accentColor.opacity(0.35) : Color.secondary.opacity(0.16), in: RoundedRectangle(cornerRadius: 12))
        }
    }
}

@available(iOS 16.0, *)
public struct CanDoQuickAccessWidget: Widget {
    public let kind: String = "CanDoQuickAccessWidget"

    public init() {}

    public var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: CanDoTimelineProvider()) { entry in
            CanDoWidgetView(entry: entry)
        }
        .configurationDisplayName("CAN Do Quick Controls")
        .description("One-tap offline Bluetooth Lock, Unlock, Remote Climate & Battery Preconditioning.")
        .supportedFamilies([
            .accessoryCircular,
            .accessoryRectangular,
            .accessoryInline,
            .systemSmall,
            .systemMedium,
        ])
    }
}
