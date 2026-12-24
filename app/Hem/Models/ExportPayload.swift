import Foundation

struct ExportPayload: Codable, Equatable {
  let schemaVersion: Int
  let source: Source
  let generatedAt: Date
  let range: RangeMetadata
  let dailyMetrics: [DailyMetric]
  let samples: [HealthSample]
  let categorySamples: [CategorySample]
  let workouts: [Workout]
  let sleep: [SleepSample]

  init(
    schemaVersion: Int = 1,
    source: Source,
    generatedAt: Date,
    range: RangeMetadata,
    dailyMetrics: [DailyMetric],
    samples: [HealthSample],
    categorySamples: [CategorySample] = [],
    workouts: [Workout],
    sleep: [SleepSample]
  ) {
    self.schemaVersion = schemaVersion
    self.source = source
    self.generatedAt = generatedAt
    self.range = range
    self.dailyMetrics = dailyMetrics
    self.samples = samples
    self.categorySamples = categorySamples
    self.workouts = workouts
    self.sleep = sleep
  }
}

extension ExportPayload {
  struct Source: Codable, Equatable {
    let app: String
    let bundleIdentifier: String
    let deviceIdentifier: String?
    let deviceName: String
    let deviceSystemName: String
    let deviceSystemVersion: String

    init(
      app: String,
      bundleIdentifier: String,
      deviceIdentifier: String? = nil,
      deviceName: String,
      deviceSystemName: String,
      deviceSystemVersion: String
    ) {
      self.app = app
      self.bundleIdentifier = bundleIdentifier
      self.deviceIdentifier = deviceIdentifier
      self.deviceName = deviceName
      self.deviceSystemName = deviceSystemName
      self.deviceSystemVersion = deviceSystemVersion
    }
  }

  struct RangeMetadata: Codable, Equatable {
    let start: Date
    let end: Date
    let calendar: String
    let timeZone: String
    let kind: String

    init(weekRange: WeekRange) {
      start = weekRange.start
      end = weekRange.end
      calendar = weekRange.calendar
      timeZone = weekRange.timeZone
      kind = weekRange.kind
    }

    private init(_ range: RangeMetadata, start: Date, end: Date) {
      self.start = start
      self.end = end
      calendar = range.calendar
      timeZone = range.timeZone
      kind = range.kind
    }

    /// The range cut in two at a day boundary, or within the day when it covers a single day.
    fileprivate func halves() -> (RangeMetadata, RangeMetadata)? {
      let days = WeekRange(start: start, end: end, calendar: exportCalendar).days()
      // Dates are encoded in whole seconds, so a cut within a day must be on one too.
      let midpoint = (start.timeIntervalSince1970 + end.timeIntervalSince1970) / 2
      let middle =
        days.count > 1
        ? days[days.count / 2] : Date(timeIntervalSince1970: midpoint.rounded(.down))
      guard start < middle, middle < end else {
        return nil
      }
      return (
        RangeMetadata(self, start: start, end: middle),
        RangeMetadata(self, start: middle, end: end)
      )
    }

    fileprivate var exportCalendar: Calendar {
      var calendar = Calendar(identifier: .gregorian)
      calendar.timeZone = TimeZone(identifier: timeZone) ?? .current
      return calendar
    }
  }

  struct QuantityValue: Codable, Equatable {
    let value: Double
    let unit: String
  }

  struct DailyMetric: Codable, Equatable {
    let date: String
    var steps: QuantityValue? = nil
    var activeEnergy: QuantityValue? = nil
    var basalEnergy: QuantityValue? = nil
    var exerciseTime: QuantityValue? = nil
    var walkingRunningDistance: QuantityValue? = nil
    var cyclingDistance: QuantityValue? = nil
    var swimmingDistance: QuantityValue? = nil
    var swimmingStrokeCount: QuantityValue? = nil
    var flightsClimbed: QuantityValue? = nil
  }

  struct HealthSample: Codable, Equatable {
    let id: String?
    let type: String
    let start: Date
    let end: Date
    let value: Double
    let unit: String

    init(
      id: String? = nil,
      type: String,
      start: Date,
      end: Date,
      value: Double,
      unit: String
    ) {
      self.id = id
      self.type = type
      self.start = start
      self.end = end
      self.value = value
      self.unit = unit
    }
  }

  struct CategorySample: Codable, Equatable {
    let id: String?
    let type: String
    let start: Date
    let end: Date
    let value: String

    init(id: String? = nil, type: String, start: Date, end: Date, value: String) {
      self.id = id
      self.type = type
      self.start = start
      self.end = end
      self.value = value
    }
  }

  struct Workout: Codable, Equatable {
    let id: String
    let activityType: String
    let start: Date
    let end: Date
    let duration: QuantityValue
    let activeEnergy: QuantityValue?
    let distance: QuantityValue?
  }

  struct SleepSample: Codable, Equatable {
    let id: String?
    let start: Date
    let end: Date
    let value: String

    init(id: String? = nil, start: Date, end: Date, value: String) {
      self.id = id
      self.start = start
      self.end = end
      self.value = value
    }
  }
}

extension ExportPayload {
  /// Two payloads covering adjacent ranges that together hold every record, or `nil` when the
  /// range is too short to cut.
  ///
  /// The ranges must differ because Hem Web keeps one stored import for each range.
  func halves() -> (ExportPayload, ExportPayload)? {
    guard let (first, second) = range.halves() else {
      return nil
    }

    // A day's totals go with the half that contains the start of the day.
    let lastDayOfFirst = ExportDateFormatting.dayString(
      for: first.end.addingTimeInterval(-1), calendar: range.exportCalendar)
    let isInFirst = { (start: Date) in start < first.end }
    func part(_ range: RangeMetadata, isFirst: Bool) -> ExportPayload {
      ExportPayload(
        schemaVersion: schemaVersion,
        source: source,
        generatedAt: generatedAt,
        range: range,
        dailyMetrics: dailyMetrics.filter { ($0.date <= lastDayOfFirst) == isFirst },
        samples: samples.filter { isInFirst($0.start) == isFirst },
        categorySamples: categorySamples.filter { isInFirst($0.start) == isFirst },
        workouts: workouts.filter { isInFirst($0.start) == isFirst },
        sleep: sleep.filter { isInFirst($0.start) == isFirst }
      )
    }

    return (part(first, isFirst: true), part(second, isFirst: false))
  }
}

enum ExportPayloadEncoding {
  static func encode(_ payload: ExportPayload) throws -> Data {
    let timeZone = TimeZone(identifier: payload.range.timeZone) ?? .current
    return try ExportDateFormatting.jsonEncoder(timeZone: timeZone).encode(payload)
  }

  /// Encodes a payload as one or more bodies, in date order, each at most `maxBytes` long.
  ///
  /// The same payload always gives the same bodies, so Hem Web recognises any it has already
  /// imported when an export is retried.
  static func encode(_ payload: ExportPayload, maxBytes: Int) throws -> [Data] {
    let body = try encode(payload)
    guard body.count > maxBytes, let (first, second) = payload.halves() else {
      return [body]
    }
    return try encode(first, maxBytes: maxBytes) + encode(second, maxBytes: maxBytes)
  }
}
