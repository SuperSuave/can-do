import ActivityKit
import Foundation

/**
 * Live Activity attributes for charging status.
 * Add this file to both the App target and the widget extension target.
 */
struct ChargingActivityAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        var title: String
        var body: String
        var socPercent: Int?
    }
}
