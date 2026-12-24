import HealthKit
import XCTest

@testable import Hem

final class ExportPayloadTests: XCTestCase {
  func testPayloadEncodingUsesSchemaAndOmitsNilMetricFields() throws {
    let range = WeekRange.previousFullWeek(
      now: try HemTestFixture.date("2026-06-24T12:00:00+01:00"),
      calendar: .exportDefault
    )
    let payload = ExportPayload(
      source: HemTestFixture.source,
      generatedAt: try HemTestFixture.date("2026-06-24T12:15:00+01:00"),
      range: ExportPayload.RangeMetadata(weekRange: range),
      dailyMetrics: [
        ExportPayload.DailyMetric(
          date: "2026-06-15",
          steps: .init(value: 8421, unit: "count"),
          activeEnergy: nil,
          basalEnergy: nil,
          exerciseTime: nil,
          walkingRunningDistance: .init(value: 6.3, unit: "km"),
          cyclingDistance: nil,
          swimmingDistance: nil,
          swimmingStrokeCount: nil,
          flightsClimbed: nil
        )
      ],
      samples: [],
      workouts: [],
      sleep: []
    )

    let data = try ExportPayloadEncoding.encode(payload)
    let json = try XCTUnwrap(String(data: data, encoding: .utf8))
    let object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    let source = try XCTUnwrap(object["source"] as? [String: Any])
    let encodedRange = try XCTUnwrap(object["range"] as? [String: Any])

    XCTAssertEqual(object["schemaVersion"] as? Int, 1)
    XCTAssertEqual(source["bundleIdentifier"] as? String, "dev.tombell.hem")
    XCTAssertEqual(encodedRange["timeZone"] as? String, "Europe/London")
    XCTAssertFalse(json.contains("null"))
  }

  func testPayloadEncodingIncludesStableRecordAndDeviceIdentifiers() throws {
    let range = try HemTestFixture.previousFullWeek()
    let date = try HemTestFixture.date("2026-06-15T08:30:00+01:00")
    let payload = ExportPayload(
      source: HemTestFixture.source,
      generatedAt: date,
      range: ExportPayload.RangeMetadata(weekRange: range),
      dailyMetrics: [],
      samples: [
        .init(
          id: "quantity-id",
          type: "bodyMass",
          start: date,
          end: date.addingTimeInterval(60),
          value: 75,
          unit: "kg")
      ],
      categorySamples: [
        .init(
          id: "category-id",
          type: "mindfulSession",
          start: date,
          end: date.addingTimeInterval(300),
          value: "logged")
      ],
      workouts: [],
      sleep: [
        .init(
          id: "sleep-id",
          start: date,
          end: date.addingTimeInterval(3600),
          value: "asleepCore")
      ]
    )

    let object = try XCTUnwrap(
      JSONSerialization.jsonObject(with: ExportPayloadEncoding.encode(payload))
        as? [String: Any])
    let source = try XCTUnwrap(object["source"] as? [String: Any])
    let samples = try XCTUnwrap(object["samples"] as? [[String: Any]])
    let categorySamples = try XCTUnwrap(object["categorySamples"] as? [[String: Any]])
    let sleep = try XCTUnwrap(object["sleep"] as? [[String: Any]])

    XCTAssertEqual(
      source["deviceIdentifier"] as? String,
      "00000000-0000-0000-0000-000000000001"
    )
    XCTAssertEqual(samples.first?["id"] as? String, "quantity-id")
    XCTAssertEqual(categorySamples.first?["id"] as? String, "category-id")
    XCTAssertEqual(sleep.first?["id"] as? String, "sleep-id")
  }

  func testLegacyPayloadWithoutIdentifiersStillDecodes() throws {
    let data = Data(
      """
      {
        "schemaVersion": 1,
        "source": {
          "app": "Hem",
          "bundleIdentifier": "dev.tombell.hem",
          "deviceName": "Legacy iPhone",
          "deviceSystemName": "iOS",
          "deviceSystemVersion": "18.0"
        },
        "generatedAt": "2026-06-16T12:00:00+01:00",
        "range": {
          "start": "2026-06-15T00:00:00+01:00",
          "end": "2026-06-16T00:00:00+01:00",
          "calendar": "gregorian",
          "timeZone": "Europe/London",
          "kind": "custom"
        },
        "dailyMetrics": [],
        "samples": [{
          "type": "bodyMass",
          "start": "2026-06-15T08:00:00+01:00",
          "end": "2026-06-15T08:01:00+01:00",
          "value": 75,
          "unit": "kg"
        }],
        "categorySamples": [{
          "type": "mindfulSession",
          "start": "2026-06-15T09:00:00+01:00",
          "end": "2026-06-15T09:05:00+01:00",
          "value": "logged"
        }],
        "workouts": [],
        "sleep": [{
          "start": "2026-06-15T22:00:00+01:00",
          "end": "2026-06-16T00:00:00+01:00",
          "value": "asleepCore"
        }]
      }
      """.utf8)

    let payload = try ExportDateFormatting.jsonDecoder.decode(ExportPayload.self, from: data)

    XCTAssertNil(payload.source.deviceIdentifier)
    XCTAssertNil(payload.samples.first?.id)
    XCTAssertNil(payload.categorySamples.first?.id)
    XCTAssertNil(payload.sleep.first?.id)
  }

  func testHealthKitUUIDRemainsStableAcrossOverlappingExports() throws {
    let type = try XCTUnwrap(HKQuantityType.quantityType(forIdentifier: .bodyMass))
    let start = try HemTestFixture.date("2026-06-15T08:00:00+01:00")
    let sample = HKQuantitySample(
      type: type,
      quantity: HKQuantity(unit: .gramUnit(with: .kilo), doubleValue: 75),
      start: start,
      end: start.addingTimeInterval(60)
    )

    let firstExportID = HealthExportService.identifier(for: sample)
    let overlappingExportID = HealthExportService.identifier(for: sample)

    XCTAssertEqual(firstExportID, sample.uuid.uuidString)
    XCTAssertEqual(overlappingExportID, firstExportID)
  }

  func testPayloadEncodingUsesStrictRFC3339OffsetsAndCalendarDates() throws {
    let range = WeekRange(
      start: try HemTestFixture.date("2026-03-29T00:00:00+00:00"),
      end: try HemTestFixture.date("2026-03-30T00:00:00+01:00"),
      calendar: .exportDefault,
      kind: "custom"
    )
    let payload = ExportPayload(
      source: HemTestFixture.source,
      generatedAt: try HemTestFixture.date("2026-03-29T12:00:00+01:00"),
      range: ExportPayload.RangeMetadata(weekRange: range),
      dailyMetrics: [
        .init(
          date: "2026-03-29",
          steps: .init(value: 1000, unit: "count"),
          activeEnergy: nil,
          basalEnergy: nil,
          exerciseTime: nil,
          walkingRunningDistance: nil,
          cyclingDistance: nil,
          swimmingDistance: nil,
          swimmingStrokeCount: nil,
          flightsClimbed: nil)
      ],
      samples: [],
      workouts: [],
      sleep: []
    )

    let object = try XCTUnwrap(
      JSONSerialization.jsonObject(with: ExportPayloadEncoding.encode(payload))
        as? [String: Any])
    let encodedRange = try XCTUnwrap(object["range"] as? [String: Any])
    let dailyMetrics = try XCTUnwrap(object["dailyMetrics"] as? [[String: Any]])
    let rfc3339Pattern =
      #"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$"#

    XCTAssertEqual(encodedRange["start"] as? String, "2026-03-29T00:00:00Z")
    XCTAssertEqual(encodedRange["end"] as? String, "2026-03-30T00:00:00+01:00")
    XCTAssertNotNil(
      (object["generatedAt"] as? String)?.range(
        of: rfc3339Pattern,
        options: .regularExpression)
    )
    XCTAssertEqual(dailyMetrics.first?["date"] as? String, "2026-03-29")
    XCTAssertNotNil(
      (dailyMetrics.first?["date"] as? String)?.range(
        of: #"^\d{4}-\d{2}-\d{2}$"#,
        options: .regularExpression)
    )
  }

  func testBoundaryRecordBelongsOnlyToTheRangeContainingItsStart() throws {
    let midnight = try HemTestFixture.date("2026-06-16T00:00:00+01:00")
    let firstDay = try WeekRange.custom(
      from: midnight.addingTimeInterval(-1), through: midnight.addingTimeInterval(-1))
    let secondDay = try WeekRange.custom(from: midnight, through: midnight)

    XCTAssertTrue(HealthExportService.isStart(firstDay.start, in: firstDay))
    XCTAssertTrue(HealthExportService.isStart(midnight.addingTimeInterval(-1), in: firstDay))
    XCTAssertFalse(HealthExportService.isStart(midnight.addingTimeInterval(-1), in: secondDay))
    XCTAssertFalse(HealthExportService.isStart(midnight, in: firstDay))
    XCTAssertTrue(HealthExportService.isStart(midnight, in: secondDay))
  }

  func testHalvesCutAtMidnightWithoutLosingRecords() throws {
    // The clocks go back on the first day.
    let payload = try payload(
      from: "2026-10-25T00:00:00+01:00", to: "2026-10-27T00:00:00+00:00",
      starts: ["2026-10-25T23:59:59+00:00", "2026-10-26T00:00:00+00:00"],
      days: ["2026-10-25", "2026-10-26"])
    let midnight = try HemTestFixture.date("2026-10-26T00:00:00+00:00")

    let (first, second) = try XCTUnwrap(payload.halves())

    XCTAssertEqual(first.range.start, payload.range.start)
    XCTAssertEqual(first.range.end, midnight)
    XCTAssertEqual(second.range.start, midnight)
    XCTAssertEqual(second.range.end, payload.range.end)
    XCTAssertEqual(first.dailyMetrics.map(\.date), ["2026-10-25"])
    XCTAssertEqual(second.dailyMetrics.map(\.date), ["2026-10-26"])
    for (part, index) in [(first, 0), (second, 1)] {
      XCTAssertEqual(part.samples, [payload.samples[index]])
      XCTAssertEqual(part.categorySamples, [payload.categorySamples[index]])
      XCTAssertEqual(part.workouts, [payload.workouts[index]])
      XCTAssertEqual(part.sleep, [payload.sleep[index]])
    }
  }

  func testHalvesOfOneDayKeepDailyTotalsInFirstHalf() throws {
    let payload = try payload(
      from: "2026-06-15T00:00:00+01:00", to: "2026-06-16T00:00:00+01:00",
      starts: ["2026-06-15T11:59:59+01:00", "2026-06-15T12:00:00+01:00"],
      days: ["2026-06-15"])

    let (first, second) = try XCTUnwrap(payload.halves())

    XCTAssertEqual(first.range.end, try HemTestFixture.date("2026-06-15T12:00:00+01:00"))
    XCTAssertEqual(first.samples, [payload.samples[0]])
    XCTAssertEqual(second.samples, [payload.samples[1]])
    XCTAssertEqual(first.dailyMetrics, payload.dailyMetrics)
    XCTAssertEqual(second.dailyMetrics, [])
  }

  func testEncodingStopsSplittingWhenRecordsShareAnInstant() throws {
    let payload = try payload(
      from: "2026-06-15T00:00:00+01:00", to: "2026-06-15T00:00:04+01:00",
      starts: ["2026-06-15T00:00:00+01:00", "2026-06-15T00:00:00+01:00"], days: [])

    XCTAssertEqual(try ExportPayloadEncoding.encode(payload, maxBytes: 1).count, 4)
  }

  /// A payload with one record of every kind at each of `starts`.
  private func payload(from start: String, to end: String, starts: [String], days: [String])
    throws -> ExportPayload
  {
    let dates = try starts.map { try HemTestFixture.date($0) }
    return ExportPayload(
      source: HemTestFixture.source,
      generatedAt: try HemTestFixture.date(end),
      range: .init(
        weekRange: WeekRange(
          start: try HemTestFixture.date(start), end: try HemTestFixture.date(end),
          calendar: .exportDefault)),
      dailyMetrics: days.map { .init(date: $0, steps: .init(value: 1, unit: "count")) },
      samples: dates.map {
        .init(type: "heartRate", start: $0, end: $0, value: 60, unit: "count/min")
      },
      categorySamples: dates.map { .init(type: "standHour", start: $0, end: $0, value: "stood") },
      workouts: dates.map {
        .init(
          id: UUID().uuidString, activityType: "walking", start: $0, end: $0,
          duration: .init(value: 1, unit: "min"), activeEnergy: nil, distance: nil)
      },
      sleep: dates.map { .init(start: $0, end: $0, value: "awake") }
    )
  }
}

final class ExportDeviceIdentifierStoreTests: XCTestCase {
  func testReusesPersistedIdentifier() throws {
    let keychain = MockKeychainStore(storedValue: "persisted-id")
    let store = ExportDeviceIdentifierStore(
      keychainStore: keychain,
      uuid: { UUID(uuidString: "00000000-0000-0000-0000-000000000002")! }
    )

    XCTAssertEqual(try store.identifier(), "persisted-id")
    XCTAssertTrue(keychain.savedValues.isEmpty)
  }

  func testGeneratesAndSavesIdentifierOnce() throws {
    let generated = UUID(uuidString: "00000000-0000-0000-0000-000000000002")!
    let keychain = MockKeychainStore()
    let store = ExportDeviceIdentifierStore(keychainStore: keychain, uuid: { generated })

    XCTAssertEqual(try store.identifier(), generated.uuidString)
    XCTAssertEqual(
      keychain.savedValues,
      [ExportDeviceIdentifierStore.account: generated.uuidString]
    )
    XCTAssertEqual(try store.identifier(), generated.uuidString)
    XCTAssertEqual(keychain.savedValues.count, 1)
  }

  func testSurfacesKeychainFailure() {
    let keychain = MockKeychainStore(error: .invalidStoredValue)
    let store = ExportDeviceIdentifierStore(keychainStore: keychain)

    XCTAssertThrowsError(try store.identifier()) { error in
      XCTAssertEqual(error as? KeychainStoreError, .invalidStoredValue)
    }
  }
}

private final class MockKeychainStore: KeychainStoring {
  var savedValues: [String: String] = [:]

  private let error: KeychainStoreError?
  private var storedValue: String?

  init(storedValue: String? = nil, error: KeychainStoreError? = nil) {
    self.storedValue = storedValue
    self.error = error
  }

  func read(account: String) throws -> String? {
    if let error {
      throw error
    }
    return storedValue
  }

  func save(_ value: String, account: String) throws {
    if let error {
      throw error
    }
    storedValue = value
    savedValues[account] = value
  }
}
