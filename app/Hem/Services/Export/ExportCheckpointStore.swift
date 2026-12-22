import Foundation

/// Tracks, for each metric, the date up to which exports have succeeded without a gap.
struct ExportCheckpointStore {
  private let lastSuccessEndsKey = "dev.tombell.hem.lastSuccessfulExportEnds"
  /// Written by app versions that shared one checkpoint between all metrics.
  private let legacyLastSuccessEndKey = "dev.tombell.hem.lastSuccessfulExportEnd"
  private let userDefaults: UserDefaults

  init(userDefaults: UserDefaults = .standard) {
    self.userDefaults = userDefaults
  }

  func loadLastSuccessEnd(for metric: ExportMetricCategory) -> Date? {
    lastSuccessEnds[metric.rawValue]
      ?? userDefaults.object(forKey: legacyLastSuccessEndKey) as? Date
  }

  /// Records a successful export of `metrics` from `start` to `end`.
  ///
  /// A checkpoint only moves forward, and only when the export starts at or before it. An export
  /// that starts later leaves a gap, so the checkpoint stays put until the gap is exported.
  func recordSuccess(for metrics: [ExportMetricCategory], from start: Date, to end: Date) {
    var ends = lastSuccessEnds
    for metric in metrics {
      if let current = loadLastSuccessEnd(for: metric), start > current || end <= current {
        continue
      }
      ends[metric.rawValue] = end
    }
    userDefaults.set(ends, forKey: lastSuccessEndsKey)
  }

  private var lastSuccessEnds: [String: Date] {
    userDefaults.dictionary(forKey: lastSuccessEndsKey) as? [String: Date] ?? [:]
  }
}
