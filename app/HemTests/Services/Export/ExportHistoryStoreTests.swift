import Foundation
import HealthKit
import XCTest

@testable import Hem

final class ExportHistoryStoreTests: XCTestCase {
  private var temporaryDirectory: URL!

  override func setUpWithError() throws {
    temporaryDirectory = FileManager.default.temporaryDirectory
      .appendingPathComponent(UUID().uuidString, isDirectory: true)
  }

  override func tearDownWithError() throws {
    if let temporaryDirectory,
      FileManager.default.fileExists(atPath: temporaryDirectory.path)
    {
      try FileManager.default.removeItem(at: temporaryDirectory)
    }
  }

  func testRecordsRoundTripNewestFirst() throws {
    let store = ExportHistoryStore(baseURL: temporaryDirectory)
    let older = try record(requestedAt: HemTestFixture.date("2026-06-24T12:00:00+01:00"))
    let newer = try record(requestedAt: HemTestFixture.date("2026-06-25T12:00:00+01:00"))

    try store.saveRecords([older, newer])

    XCTAssertEqual(try store.loadRecords().map(\.id), [newer.id, older.id])
  }

  func testLegacyRecordWithoutCategoryOrServerFieldsStillDecodes() throws {
    let record = try record(requestedAt: HemTestFixture.date("2026-06-24T12:00:00+01:00"))
    let encoded = try JSONEncoder.exportStore.encode([record])
    var records = try XCTUnwrap(JSONSerialization.jsonObject(with: encoded) as? [[String: Any]])
    var counts = try XCTUnwrap(records[0]["counts"] as? [String: Any])
    counts.removeValue(forKey: "categorySampleCount")
    records[0]["counts"] = counts
    records[0].removeValue(forKey: "serverImportID")
    records[0].removeValue(forKey: "serverImportStatus")
    records[0].removeValue(forKey: "serverCounts")
    records[0].removeValue(forKey: "nextRetryAt")

    let data = try JSONSerialization.data(withJSONObject: records)
    let decoded = try JSONDecoder.exportStore.decode([ExportRecord].self, from: data)

    XCTAssertEqual(decoded.first?.counts.categorySampleCount, 0)
    XCTAssertNil(decoded.first?.serverImportID)
    XCTAssertNil(decoded.first?.serverImportStatus)
    XCTAssertNil(decoded.first?.serverCounts)
    XCTAssertNil(decoded.first?.nextRetryAt)
  }

  func testQueuedPayloadRoundTripAndDelete() throws {
    let store = ExportHistoryStore(baseURL: temporaryDirectory)
    let payload = try HemTestFixture.payload()

    try store.savePayload(payload, named: "payload.json")
    XCTAssertEqual(try store.loadPayload(named: "payload.json"), payload)

    try store.deletePayload(named: "payload.json")
    XCTAssertThrowsError(try store.loadPayload(named: "payload.json"))
  }

  private func record(requestedAt: Date) throws -> ExportRecord {
    ExportRecord(
      id: UUID(),
      range: try HemTestFixture.previousFullWeek(),
      mode: .manual,
      metrics: ExportMetricCategory.allCases,
      status: .succeeded,
      destinationHost: "hem-web.local",
      endpointURLString: "https://hem-web.local/apple-health/import",
      requestedAt: requestedAt,
      startedAt: requestedAt,
      completedAt: requestedAt,
      attemptCount: 1,
      counts: .empty,
      retrySourceID: nil,
      payloadFileName: nil,
      errorMessage: nil,
      errorCode: nil,
      httpStatus: 201
    )
  }
}

final class ExportCoordinatorHistoryTests: XCTestCase {
  func testShortcutSendAddsHistoryRecord() async throws {
    let suiteName = UUID().uuidString
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
    defer { defaults.removePersistentDomain(forName: suiteName) }

    let keychainStore = KeychainStore(service: "dev.tombell.hem.tests.\(UUID().uuidString)")
    defer { try? keychainStore.delete(account: "hemWebBearerToken") }

    let endpoint = try HemWebEndpoint(text: "https://hem-web.local")
    let configurationStore = HemWebConfigurationStore(
      userDefaults: defaults,
      keychainStore: keychainStore
    )
    try configurationStore.save(
      endpointText: endpoint.importURL.absoluteString,
      bearerToken: "token"
    )

    let response = try XCTUnwrap(
      HTTPURLResponse(
        url: endpoint.importURL,
        statusCode: 201,
        httpVersion: nil,
        headerFields: nil)
    )
    let store = MockExportHistoryStore(records: [])
    let requestedAt = try HemTestFixture.date("2026-06-25T12:00:00+01:00")
    let recordID = UUID()
    let coordinator = ExportCoordinator(
      configurationStore: configurationStore,
      client: HemWebClient(
        session: MockHTTPSession(data: Self.createdResponse, response: response)),
      historyStore: store,
      uuid: { recordID },
      now: { requestedAt }
    )
    let range = try HemTestFixture.previousFullWeek()
    let payload = try HemTestFixture.payload()
    let draft = ExportDraft(
      range: range,
      mode: .shortcut,
      metrics: ExportMetricCategory.allCases,
      destinationHost: endpoint.host,
      endpointURLString: endpoint.importURL.absoluteString,
      payload: payload,
      counts: ExportCounts(payload: payload, range: range),
      warnings: []
    )

    _ = try await coordinator.send(draft)

    let record = try XCTUnwrap(store.records.first)
    XCTAssertEqual(record.id, recordID)
    XCTAssertEqual(record.mode, .shortcut)
    XCTAssertEqual(record.status, .succeeded)
    XCTAssertEqual(record.httpStatus, 201)
    XCTAssertEqual(record.serverImportID, 42)
    XCTAssertEqual(record.serverImportStatus, .created)
    XCTAssertEqual(record.serverCounts?.categorySamples, 2)
  }

  func testShortcutPreparationFailureAddsHistoryRecord() async throws {
    let suiteName = UUID().uuidString
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
    defer { defaults.removePersistentDomain(forName: suiteName) }

    let keychainStore = KeychainStore(service: "dev.tombell.hem.tests.\(UUID().uuidString)")
    defer { try? keychainStore.delete(account: "hemWebBearerToken") }

    let endpoint = try HemWebEndpoint(text: "https://hem-web.local")
    let configurationStore = HemWebConfigurationStore(
      userDefaults: defaults,
      keychainStore: keychainStore
    )
    try configurationStore.save(
      endpointText: endpoint.importURL.absoluteString,
      bearerToken: ""
    )

    let store = MockExportHistoryStore(records: [])
    let requestedAt = try HemTestFixture.date("2026-06-25T12:00:00+01:00")
    let recordID = UUID()
    let coordinator = ExportCoordinator(
      configurationStore: configurationStore,
      historyStore: store,
      uuid: { recordID },
      now: { requestedAt }
    )
    let range = try HemTestFixture.previousFullWeek()

    do {
      _ = try await coordinator.exportFromShortcut(range: range, metrics: [.steps])
      XCTFail("Expected shortcut export to fail without a bearer token.")
    } catch {
      XCTAssertEqual(error as? HemWebClientError, .missingToken)
    }

    let record = try XCTUnwrap(store.records.first)
    XCTAssertEqual(record.id, recordID)
    XCTAssertEqual(record.mode, .shortcut)
    XCTAssertEqual(record.metrics, [.steps])
    XCTAssertEqual(record.status, .failed)
    XCTAssertEqual(record.destinationHost, endpoint.host)
    XCTAssertEqual(record.endpointURLString, endpoint.importURL.absoluteString)
    XCTAssertEqual(record.requestedAt, requestedAt)
    XCTAssertEqual(record.startedAt, requestedAt)
    XCTAssertEqual(record.completedAt, requestedAt)
    XCTAssertEqual(record.counts, .empty)
    XCTAssertEqual(record.errorMessage, HemWebClientError.missingToken.errorDescription)
    XCTAssertEqual(record.errorCode, "HemWebClientError")
    XCTAssertNil(record.httpStatus)
  }

  func testShortcutLockedHealthPreparationQueuesHistoryRecord() async throws {
    let deferredMessage =
      "Health access is not available while the iPhone is locked. Hem will retry after unlock."
    let suiteName = UUID().uuidString
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
    defer { defaults.removePersistentDomain(forName: suiteName) }

    let keychainStore = KeychainStore(service: "dev.tombell.hem.tests.\(UUID().uuidString)")
    defer { try? keychainStore.delete(account: "hemWebBearerToken") }

    let endpoint = try HemWebEndpoint(text: "https://hem-web.local")
    let configurationStore = HemWebConfigurationStore(
      userDefaults: defaults,
      keychainStore: keychainStore
    )
    try configurationStore.save(
      endpointText: endpoint.importURL.absoluteString,
      bearerToken: "token"
    )

    let store = MockExportHistoryStore(records: [])
    let requestedAt = try HemTestFixture.date("2026-06-25T12:00:00+01:00")
    let recordID = UUID()
    let coordinator = ExportCoordinator(
      configurationStore: configurationStore,
      exportService: MockHealthExportService { _, _ in
        throw HKError(.errorDatabaseInaccessible)
      },
      historyStore: store,
      uuid: { recordID },
      now: { requestedAt }
    )
    let range = try HemTestFixture.previousFullWeek()

    do {
      _ = try await coordinator.exportFromShortcut(range: range, metrics: [.steps])
      XCTFail("Expected shortcut export to defer while HealthKit is locked.")
    } catch {
      XCTAssertEqual(error as? ExportCoordinatorError, .exportDeferred)
    }

    let record = try XCTUnwrap(store.records.first)
    XCTAssertEqual(record.id, recordID)
    XCTAssertEqual(record.mode, .shortcut)
    XCTAssertEqual(record.metrics, [.steps])
    XCTAssertEqual(record.status, .queued)
    XCTAssertEqual(record.destinationHost, endpoint.host)
    XCTAssertEqual(record.endpointURLString, endpoint.importURL.absoluteString)
    XCTAssertEqual(record.requestedAt, requestedAt)
    XCTAssertEqual(record.startedAt, requestedAt)
    XCTAssertNil(record.completedAt)
    XCTAssertEqual(record.counts, .empty)
    XCTAssertEqual(record.errorMessage, deferredMessage)
    XCTAssertEqual(record.errorCode, "HKError")
    XCTAssertNil(record.payloadFileName)
    XCTAssertNil(record.httpStatus)
  }

  func testDrainQueueCompletesDeferredShortcutRecord() async throws {
    let deferredMessage =
      "Health access is not available while the iPhone is locked. Hem will retry after unlock."
    let suiteName = UUID().uuidString
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
    defer { defaults.removePersistentDomain(forName: suiteName) }

    let keychainStore = KeychainStore(service: "dev.tombell.hem.tests.\(UUID().uuidString)")
    defer { try? keychainStore.delete(account: "hemWebBearerToken") }

    let endpoint = try HemWebEndpoint(text: "https://hem-web.local")
    let configurationStore = HemWebConfigurationStore(
      userDefaults: defaults,
      keychainStore: keychainStore
    )
    try configurationStore.save(
      endpointText: endpoint.importURL.absoluteString,
      bearerToken: "token"
    )

    let range = try HemTestFixture.previousFullWeek()
    let requestedAt = try HemTestFixture.date("2026-06-25T08:00:00+01:00")
    let completedAt = try HemTestFixture.date("2026-06-25T09:00:00+01:00")
    let recordID = UUID()
    let queued = ExportRecord(
      id: recordID,
      range: range,
      mode: .shortcut,
      metrics: [.steps],
      status: .queued,
      destinationHost: endpoint.host,
      endpointURLString: endpoint.importURL.absoluteString,
      requestedAt: requestedAt,
      startedAt: requestedAt,
      completedAt: nil,
      attemptCount: 1,
      counts: .empty,
      retrySourceID: nil,
      payloadFileName: nil,
      errorMessage: deferredMessage,
      errorCode: "HKError",
      httpStatus: nil
    )
    let payload = try HemTestFixture.payload()
    let response = try XCTUnwrap(
      HTTPURLResponse(
        url: endpoint.importURL,
        statusCode: 201,
        httpVersion: nil,
        headerFields: nil)
    )
    let store = MockExportHistoryStore(records: [queued])
    let coordinator = ExportCoordinator(
      configurationStore: configurationStore,
      exportService: MockHealthExportService { requestedRange, requestedMetrics in
        XCTAssertEqual(requestedRange, range)
        XCTAssertEqual(requestedMetrics, [.steps])
        return payload
      },
      client: HemWebClient(
        session: MockHTTPSession(data: Self.createdResponse, response: response)),
      historyStore: store,
      now: { completedAt }
    )

    await coordinator.drainQueue()

    XCTAssertEqual(store.records.count, 1)
    let record = try XCTUnwrap(store.records.first)
    XCTAssertEqual(record.id, recordID)
    XCTAssertEqual(record.mode, .shortcut)
    XCTAssertEqual(record.status, .succeeded)
    XCTAssertEqual(record.attemptCount, 2)
    XCTAssertEqual(record.counts, ExportCounts(payload: payload, range: range))
    XCTAssertEqual(record.completedAt, completedAt)
    XCTAssertNil(record.errorMessage)
    XCTAssertNil(record.errorCode)
    XCTAssertNil(record.payloadFileName)
    XCTAssertEqual(record.httpStatus, 201)
    XCTAssertEqual(record.serverImportStatus, .created)
  }

  func testDeleteRecordRemovesRecordAndQueuedPayload() async throws {
    let queued = try record(
      requestedAt: HemTestFixture.date("2026-06-25T12:00:00+01:00"),
      payloadFileName: "queued.json"
    )
    let succeeded = try record(requestedAt: HemTestFixture.date("2026-06-24T12:00:00+01:00"))
    let store = MockExportHistoryStore(records: [queued, succeeded])
    let coordinator = ExportCoordinator(historyStore: store)

    try await coordinator.deleteRecord(id: queued.id)

    XCTAssertEqual(store.records, [succeeded])
    XCTAssertEqual(store.deletedPayloads, ["queued.json"])
  }

  func testDeleteMissingRecordThrows() async throws {
    let store = MockExportHistoryStore(records: [])
    let coordinator = ExportCoordinator(historyStore: store)

    do {
      try await coordinator.deleteRecord(id: UUID())
      XCTFail("Expected deleting a missing record to throw.")
    } catch {
      XCTAssertEqual(error as? ExportCoordinatorError, .recordNotFound)
    }
  }

  func testConcurrentDrainsSendQueuedRecordOnce() async throws {
    let (configurationStore, endpoint) = try configuredStore()
    let now = try HemTestFixture.date("2026-06-25T12:00:00+01:00")
    let queued = try record(requestedAt: now, payloadFileName: "queued.json")
    let response = try XCTUnwrap(
      HTTPURLResponse(
        url: endpoint.importURL,
        statusCode: 201,
        httpVersion: nil,
        headerFields: nil)
    )
    let session = MockHTTPSession(
      data: Self.createdResponse,
      response: response,
      delay: .milliseconds(50)
    )
    let store = MockExportHistoryStore(
      records: [queued],
      payloads: ["queued.json": try HemTestFixture.payload()]
    )
    let lock = ExportLock()
    let first = ExportCoordinator(
      configurationStore: configurationStore,
      client: HemWebClient(session: session),
      historyStore: store,
      lock: lock,
      now: { now }
    )
    let second = ExportCoordinator(
      configurationStore: configurationStore,
      client: HemWebClient(session: session),
      historyStore: store,
      lock: lock,
      now: { now }
    )

    async let firstDrain: Void = first.drainQueue()
    async let secondDrain: Void = second.drainQueue()
    _ = await (firstDrain, secondDrain)

    XCTAssertEqual(session.requestCount, 1)
    XCTAssertEqual(store.records.first?.status, .succeeded)
    XCTAssertEqual(store.records.first?.attemptCount, 2)
  }

  func testRateLimitedManualExportQueuesPayloadUntilRetryDate() async throws {
    let (configurationStore, endpoint) = try configuredStore()
    let response = try XCTUnwrap(
      HTTPURLResponse(
        url: endpoint.importURL,
        statusCode: 429,
        httpVersion: nil,
        headerFields: ["Retry-After": "120"])
    )
    let now = try HemTestFixture.date("2026-06-25T12:00:00+01:00")
    let store = MockExportHistoryStore(records: [])
    let coordinator = ExportCoordinator(
      configurationStore: configurationStore,
      client: HemWebClient(
        session: MockHTTPSession(
          data: Self.errorResponse(category: "rate_limit", message: "Rate limit exceeded"),
          response: response
        ),
        now: { now }
      ),
      historyStore: store,
      now: { now }
    )
    let range = try HemTestFixture.previousFullWeek()
    let payload = try HemTestFixture.payload()
    let draft = ExportDraft(
      range: range,
      mode: .manual,
      metrics: [.steps],
      destinationHost: endpoint.host,
      endpointURLString: endpoint.importURL.absoluteString,
      payload: payload,
      counts: ExportCounts(payload: payload, range: range),
      warnings: []
    )

    do {
      _ = try await coordinator.send(draft)
      XCTFail("Expected rate-limited export to be queued.")
    } catch {
      XCTAssertEqual((error as? HemWebClientError)?.statusCode, 429)
    }

    let record = try XCTUnwrap(store.records.first)
    XCTAssertEqual(record.status, .queued)
    XCTAssertEqual(record.httpStatus, 429)
    XCTAssertEqual(record.nextRetryAt, now.addingTimeInterval(120))
    XCTAssertNotNil(record.payloadFileName)
    XCTAssertEqual(store.payloads.count, 1)
  }

  func testUnauthorizedManualExportFailsWithoutQueueingPayload() async throws {
    let (configurationStore, endpoint) = try configuredStore()
    let response = try XCTUnwrap(
      HTTPURLResponse(
        url: endpoint.importURL,
        statusCode: 401,
        httpVersion: nil,
        headerFields: nil)
    )
    let store = MockExportHistoryStore(records: [])
    let coordinator = ExportCoordinator(
      configurationStore: configurationStore,
      client: HemWebClient(
        session: MockHTTPSession(
          data: Self.errorResponse(category: "auth", message: "Unauthorized"),
          response: response
        )
      ),
      historyStore: store
    )
    let range = try HemTestFixture.previousFullWeek()
    let payload = try HemTestFixture.payload()
    let draft = ExportDraft(
      range: range,
      mode: .manual,
      metrics: [.steps],
      destinationHost: endpoint.host,
      endpointURLString: endpoint.importURL.absoluteString,
      payload: payload,
      counts: ExportCounts(payload: payload, range: range),
      warnings: []
    )

    do {
      _ = try await coordinator.send(draft)
      XCTFail("Expected unauthorized export to fail.")
    } catch {
      XCTAssertEqual((error as? HemWebClientError)?.statusCode, 401)
    }

    let record = try XCTUnwrap(store.records.first)
    XCTAssertEqual(record.status, .failed)
    XCTAssertEqual(record.httpStatus, 401)
    XCTAssertNil(record.payloadFileName)
    XCTAssertTrue(store.payloads.isEmpty)
  }

  func testDrainSkipsRateLimitedRecordBeforeRetryDate() async throws {
    let now = try HemTestFixture.date("2026-06-25T12:00:00+01:00")
    let queued = try record(
      requestedAt: now,
      payloadFileName: "queued.json",
      nextRetryAt: now.addingTimeInterval(120)
    )
    let store = MockExportHistoryStore(
      records: [queued],
      payloads: ["queued.json": try HemTestFixture.payload()]
    )
    let coordinator = ExportCoordinator(historyStore: store, now: { now })

    await coordinator.drainQueue()

    XCTAssertEqual(store.records.first?.status, .queued)
    XCTAssertEqual(store.records.first?.attemptCount, 1)
    XCTAssertEqual(store.payloads.count, 1)
  }

  func testQueuedServerFailureRemainsQueuedForRetry() async throws {
    let (configurationStore, endpoint) = try configuredStore()
    let now = try HemTestFixture.date("2026-06-25T12:00:00+01:00")
    let queued = try record(
      requestedAt: now,
      payloadFileName: "queued.json"
    )
    let response = try XCTUnwrap(
      HTTPURLResponse(
        url: endpoint.importURL,
        statusCode: 500,
        httpVersion: nil,
        headerFields: nil)
    )
    let store = MockExportHistoryStore(
      records: [queued],
      payloads: ["queued.json": try HemTestFixture.payload()]
    )
    let coordinator = ExportCoordinator(
      configurationStore: configurationStore,
      client: HemWebClient(
        session: MockHTTPSession(
          data: Self.errorResponse(category: "server_error", message: "Import failed"),
          response: response
        )
      ),
      historyStore: store,
      now: { now }
    )

    do {
      _ = try await coordinator.retry(recordID: queued.id)
      XCTFail("Expected queued retry to fail.")
    } catch {
      XCTAssertEqual((error as? HemWebClientError)?.statusCode, 500)
    }

    let record = try XCTUnwrap(store.records.first)
    XCTAssertEqual(record.status, .queued)
    XCTAssertEqual(record.attemptCount, 2)
    XCTAssertEqual(record.httpStatus, 500)
    XCTAssertEqual(record.payloadFileName, "queued.json")
  }

  func testDrainQueueResendsInterruptedExportWhosePayloadIsMissing() async throws {
    let now = try day(25)
    var interrupted = try record(requestedAt: now.addingTimeInterval(-60))
    interrupted.status = .sending
    interrupted.payloadFileName = "missing.json"
    let store = MockExportHistoryStore(records: [interrupted])
    let payload = try HemTestFixture.payload()
    let (coordinator, _) = try successfulCoordinator(
      now: now,
      historyStore: store,
      exportService: MockHealthExportService { _, _ in payload }
    )

    await coordinator.drainQueue()

    let record = try XCTUnwrap(store.records.first)
    XCTAssertEqual(store.records.count, 1)
    XCTAssertEqual(record.id, interrupted.id)
    XCTAssertEqual(record.status, .succeeded)
    XCTAssertEqual(record.attemptCount, 2)
    XCTAssertNil(record.errorMessage)
    XCTAssertNil(record.payloadFileName)
  }

  func testInterruptedExportStaysQueuedWhileHealthIsLocked() async throws {
    let now = try day(25)
    var interrupted = try record(requestedAt: now.addingTimeInterval(-60))
    interrupted.status = .sending
    let store = MockExportHistoryStore(records: [interrupted])
    let (coordinator, _) = try successfulCoordinator(
      now: now,
      historyStore: store,
      exportService: MockHealthExportService { _, _ in
        throw HKError(.errorDatabaseInaccessible)
      }
    )

    await coordinator.drainQueue()

    XCTAssertEqual(store.records.map(\.status), [.queued])
  }

  func testShortcutSendsOlderQueuedExportsBeforeItsOwn() async throws {
    let queued = try record(requestedAt: day(24), payloadFileName: "queued.json")
    let store = MockExportHistoryStore(
      records: [queued], payloads: ["queued.json": try HemTestFixture.payload()])
    let payload = try HemTestFixture.payload()
    let (coordinator, _) = try successfulCoordinator(
      now: day(25),
      historyStore: store,
      exportService: MockHealthExportService { _, _ in
        XCTAssertEqual(store.records.map(\.status), [.queued, .succeeded])
        return payload
      }
    )

    let summary = try await coordinator.exportFromShortcut(
      range: days(24, through: 24), metrics: [.steps])

    XCTAssertEqual(summary.range, try days(24, through: 24))
    XCTAssertEqual(store.records.map(\.mode), [.shortcut, .manual])
    XCTAssertEqual(store.records.map(\.status), [.succeeded, .succeeded])
    XCTAssertTrue(store.payloads.isEmpty)
  }

  func testShortcutStopsSendingQueueWhenServerIsUnavailable() async throws {
    let (configurationStore, endpoint) = try configuredStore()
    let response = try XCTUnwrap(
      HTTPURLResponse(
        url: endpoint.importURL, statusCode: 503, httpVersion: nil, headerFields: nil))
    let session = MockHTTPSession(
      data: Self.errorResponse(category: "server_error", message: "Unavailable"),
      response: response)
    let payload = try HemTestFixture.payload()
    let store = MockExportHistoryStore(
      records: [
        try record(requestedAt: day(24), payloadFileName: "newer.json"),
        try record(requestedAt: day(23), payloadFileName: "older.json"),
      ],
      payloads: ["newer.json": payload, "older.json": payload]
    )
    let now = try day(25)
    let coordinator = ExportCoordinator(
      configurationStore: configurationStore,
      exportService: MockHealthExportService { _, _ in payload },
      client: HemWebClient(session: session),
      historyStore: store,
      now: { now }
    )

    do {
      _ = try await coordinator.exportFromShortcut(
        range: days(24, through: 24), metrics: [.steps])
      XCTFail("Expected the shortcut export to fail while the server is unavailable.")
    } catch {
      XCTAssertEqual((error as? HemWebClientError)?.statusCode, 503)
    }

    XCTAssertEqual(session.requestCount, 2, "One queued export, then the shortcut's own")
    XCTAssertEqual(store.records.map(\.status), [.queued, .queued, .queued])
    XCTAssertEqual(store.records.map(\.attemptCount), [1, 1, 2])
  }

  func testDrainQueueDoesNotResendExportInProgress() async throws {
    let now = try day(25)
    let store = MockExportHistoryStore(records: [])
    let (configurationStore, endpoint) = try configuredStore()
    let response = try XCTUnwrap(
      HTTPURLResponse(
        url: endpoint.importURL, statusCode: 201, httpVersion: nil, headerFields: nil))
    let session = MockHTTPSession(
      data: Self.createdResponse, response: response, delay: .milliseconds(200))
    let lock = ExportLock()
    let makeCoordinator = {
      ExportCoordinator(
        configurationStore: configurationStore,
        client: HemWebClient(session: session),
        historyStore: store,
        checkpointStore: ExportCheckpointStore(
          userDefaults: try XCTUnwrap(UserDefaults(suiteName: UUID().uuidString))),
        lock: lock,
        now: { now }
      )
    }
    let sender = try makeCoordinator()
    let drainer = try makeCoordinator()
    let draft = try draft(range: days(24, through: 24))

    async let summary = sender.send(draft)
    while store.records.first?.status != .sending {
      try await Task.sleep(for: .milliseconds(5))
    }
    await drainer.drainQueue()
    _ = try await summary

    XCTAssertEqual(session.requestCount, 1)
    XCTAssertEqual(store.records.map(\.status), [.succeeded])
  }

  func testBackfillExportDoesNotMoveCheckpointBackwards() async throws {
    let (coordinator, checkpointStore) = try successfulCoordinator(now: day(25))
    let recentRange = try days(22, through: 23)

    _ = try await coordinator.send(draft(range: recentRange))
    _ = try await coordinator.send(draft(range: days(1, through: 7)))

    XCTAssertEqual(checkpointStore.loadLastSuccessEnd(for: .steps), recentRange.end)
  }

  func testExportAfterGapKeepsSkippedDaysInIncrementalRange() async throws {
    let (coordinator, checkpointStore) = try successfulCoordinator(now: day(25))

    _ = try await coordinator.send(draft(range: days(8, through: 14)))
    _ = try await coordinator.send(draft(range: days(24, through: 24)))

    XCTAssertEqual(checkpointStore.loadLastSuccessEnd(for: .steps), try day(15))
    let range = try XCTUnwrap(coordinator.incrementalRange(metrics: [.steps]))
    XCTAssertEqual(range.start, try day(13), "Starts two days early for late Watch data")
    XCTAssertEqual(range.end, try day(25))

    _ = try await coordinator.send(draft(range: range))

    XCTAssertEqual(checkpointStore.loadLastSuccessEnd(for: .steps), try day(25))
    XCTAssertNil(coordinator.incrementalRange(metrics: [.steps]))
  }

  func testExportOnlyAdvancesItsOwnMetrics() async throws {
    let (coordinator, _) = try successfulCoordinator(now: day(25))

    _ = try await coordinator.send(draft(range: days(8, through: 14), metrics: [.steps, .sleep]))
    _ = try await coordinator.send(draft(range: days(15, through: 24), metrics: [.steps]))

    XCTAssertNil(coordinator.incrementalRange(metrics: [.steps]))
    XCTAssertEqual(coordinator.incrementalRange(metrics: [.steps, .sleep])?.start, try day(13))
    XCTAssertNil(coordinator.incrementalRange(metrics: [.heart]))
  }

  func testCheckpointStopsWhereThePayloadWasRead() async throws {
    let readAt = try day(24).addingTimeInterval(12 * 60 * 60)
    let (coordinator, checkpointStore) = try successfulCoordinator(now: day(26))

    // Read at midday on the 24th, but queued and only sent on the 26th.
    _ = try await coordinator.send(draft(range: days(24, through: 24), generatedAt: readAt))

    XCTAssertEqual(checkpointStore.loadLastSuccessEnd(for: .steps), readAt)
  }

  func testSharedCheckpointFromOlderVersionAppliesToEveryMetric() throws {
    let defaults = try XCTUnwrap(UserDefaults(suiteName: UUID().uuidString))
    defaults.set(try day(15), forKey: "dev.tombell.hem.lastSuccessfulExportEnd")
    let store = ExportCheckpointStore(userDefaults: defaults)

    store.recordSuccess(for: [.steps], from: try day(15), to: try day(20))

    XCTAssertEqual(store.loadLastSuccessEnd(for: .steps), try day(20))
    XCTAssertEqual(store.loadLastSuccessEnd(for: .sleep), try day(15))
  }

  func testRetryingFailedRecordAddsLinkedRecordAndKeepsOriginal() async throws {
    let now = try HemTestFixture.date("2026-06-25T12:00:00+01:00")
    var failed = try record(requestedAt: now.addingTimeInterval(-60))
    failed.status = .failed
    let store = MockExportHistoryStore(records: [failed])
    let (configurationStore, endpoint) = try configuredStore()
    let response = try XCTUnwrap(
      HTTPURLResponse(
        url: endpoint.importURL,
        statusCode: 201,
        httpVersion: nil,
        headerFields: nil)
    )
    let payload = try HemTestFixture.payload()
    let coordinator = ExportCoordinator(
      configurationStore: configurationStore,
      exportService: MockHealthExportService { _, _ in payload },
      client: HemWebClient(
        session: MockHTTPSession(data: Self.createdResponse, response: response)),
      historyStore: store,
      checkpointStore: ExportCheckpointStore(
        userDefaults: try XCTUnwrap(UserDefaults(suiteName: UUID().uuidString))
      ),
      now: { now }
    )

    _ = try await coordinator.retry(recordID: failed.id)

    XCTAssertEqual(store.records.count, 2)
    let retry = try XCTUnwrap(store.records.first)
    XCTAssertEqual(retry.mode, .retry)
    XCTAssertEqual(retry.status, .succeeded)
    XCTAssertEqual(retry.retrySourceID, failed.id)
    XCTAssertEqual(retry.attemptCount, 2)
    XCTAssertEqual(store.records.last, failed)
  }

  func testPrepareWarnsAboutEachSelectedCategoryWithoutData() async throws {
    let (configurationStore, _) = try configuredStore()
    let basePayload = try HemTestFixture.payload()
    let respiratoryRate = ExportPayload.HealthSample(
      type: "respiratoryRate",
      start: basePayload.range.start,
      end: basePayload.range.start,
      value: 14,
      unit: "count/min"
    )
    let payload = ExportPayload(
      source: basePayload.source,
      generatedAt: basePayload.generatedAt,
      range: basePayload.range,
      dailyMetrics: [],
      samples: [respiratoryRate],
      workouts: [],
      sleep: []
    )
    let coordinator = ExportCoordinator(
      configurationStore: configurationStore,
      exportService: MockHealthExportService { _, _ in payload },
      historyStore: MockExportHistoryStore(records: [])
    )

    let draft = try await coordinator.prepare(
      range: try HemTestFixture.previousFullWeek(),
      metrics: [.sleep, .heart, .vitals]
    )

    XCTAssertEqual(
      draft.warnings,
      [
        "No data found for Heart, Sleep. Data may be missing or Health access may not be granted."
      ]
    )
  }

  private func successfulCoordinator(
    now: Date,
    historyStore: MockExportHistoryStore = MockExportHistoryStore(records: []),
    exportService: any HealthExportServicing = HealthExportService()
  ) throws -> (ExportCoordinator, ExportCheckpointStore) {
    let (configurationStore, endpoint) = try configuredStore()
    let response = try XCTUnwrap(
      HTTPURLResponse(
        url: endpoint.importURL,
        statusCode: 201,
        httpVersion: nil,
        headerFields: nil)
    )
    let checkpointStore = ExportCheckpointStore(
      userDefaults: try XCTUnwrap(UserDefaults(suiteName: UUID().uuidString))
    )
    let coordinator = ExportCoordinator(
      configurationStore: configurationStore,
      exportService: exportService,
      client: HemWebClient(
        session: MockHTTPSession(data: Self.createdResponse, response: response)),
      historyStore: historyStore,
      checkpointStore: checkpointStore,
      now: { now }
    )
    return (coordinator, checkpointStore)
  }

  /// Midnight on the given day of June 2026.
  private func day(_ day: Int) throws -> Date {
    try HemTestFixture.date(String(format: "2026-06-%02dT00:00:00+01:00", day))
  }

  private func days(_ first: Int, through last: Int) throws -> WeekRange {
    try WeekRange.custom(from: day(first), through: day(last))
  }

  private func draft(
    range: WeekRange,
    metrics: [ExportMetricCategory] = [.steps],
    generatedAt: Date? = nil
  ) throws -> ExportDraft {
    let payload = ExportPayload(
      source: HemTestFixture.source,
      generatedAt: generatedAt ?? range.end,
      range: ExportPayload.RangeMetadata(weekRange: range),
      dailyMetrics: [],
      samples: [],
      workouts: [],
      sleep: []
    )
    return ExportDraft(
      range: range,
      mode: .manual,
      metrics: metrics,
      destinationHost: "hem-web.local",
      endpointURLString: "https://hem-web.local/apple-health/import",
      payload: payload,
      counts: ExportCounts(payload: payload, range: range),
      warnings: []
    )
  }

  private func record(
    requestedAt: Date,
    payloadFileName: String? = nil,
    nextRetryAt: Date? = nil
  ) throws -> ExportRecord {
    ExportRecord(
      id: UUID(),
      range: try HemTestFixture.previousFullWeek(),
      mode: .manual,
      metrics: ExportMetricCategory.allCases,
      status: payloadFileName == nil ? .succeeded : .queued,
      destinationHost: "hem-web.local",
      endpointURLString: "https://hem-web.local/apple-health/import",
      requestedAt: requestedAt,
      startedAt: requestedAt,
      completedAt: requestedAt,
      attemptCount: 1,
      counts: .empty,
      retrySourceID: nil,
      payloadFileName: payloadFileName,
      errorMessage: nil,
      errorCode: nil,
      httpStatus: payloadFileName == nil ? 201 : nil,
      nextRetryAt: nextRetryAt
    )
  }

  private func configuredStore() throws -> (HemWebConfigurationStore, HemWebEndpoint) {
    let defaults = try XCTUnwrap(UserDefaults(suiteName: UUID().uuidString))
    let endpoint = try HemWebEndpoint(text: "https://hem-web.local")
    let store = HemWebConfigurationStore(
      userDefaults: defaults,
      keychainStore: KeychainStore(service: "dev.tombell.hem.tests.\(UUID().uuidString)")
    )
    try store.save(
      endpointText: endpoint.importURL.absoluteString,
      bearerToken: "token"
    )
    return (store, endpoint)
  }

  private static func errorResponse(category: String, message: String) -> Data {
    Data(
      """
      {"ok":false,"error":{"category":"\(category)","message":"\(message)"}}
      """.utf8)
  }

  private static var createdResponse: Data {
    Data(
      """
      {
        "ok": true,
        "importId": 42,
        "status": "created",
        "counts": {
          "categorySamples": 2,
          "dailyMetrics": 4,
          "samples": 1,
          "sleep": 1,
          "workouts": 1
        }
      }
      """.utf8)
  }
}

final class MetricSelectionStoreTests: XCTestCase {
  func testDefaultsToAllMetrics() {
    let suiteName = UUID().uuidString
    let defaults = UserDefaults(suiteName: suiteName)!
    defer { defaults.removePersistentDomain(forName: suiteName) }
    let store = MetricSelectionStore(userDefaults: defaults)

    XCTAssertEqual(store.load(), Set(ExportMetricCategory.allCases))
  }

  func testSavesSelectedMetrics() {
    let suiteName = UUID().uuidString
    let defaults = UserDefaults(suiteName: suiteName)!
    defer { defaults.removePersistentDomain(forName: suiteName) }
    let store = MetricSelectionStore(userDefaults: defaults)
    let metrics: Set<ExportMetricCategory> = [.steps, .sleep]

    store.save(metrics)

    XCTAssertEqual(store.load(), metrics)
  }
}

final class ExportDateRangeStoreTests: XCTestCase {
  func testDefaultsToProvidedRange() throws {
    let suiteName = UUID().uuidString
    let defaults = UserDefaults(suiteName: suiteName)!
    defer { defaults.removePersistentDomain(forName: suiteName) }
    let store = ExportDateRangeStore(userDefaults: defaults)
    let range = try HemTestFixture.previousFullWeek()

    let dates = store.load(defaultRange: range)

    XCTAssertEqual(dates.startDate, range.start)
    XCTAssertEqual(
      dates.throughDate,
      Calendar.exportDefault.date(byAdding: .day, value: -1, to: range.end)
    )
  }

  func testSavesSelectedDateRange() throws {
    let suiteName = UUID().uuidString
    let defaults = UserDefaults(suiteName: suiteName)!
    defer { defaults.removePersistentDomain(forName: suiteName) }
    let store = ExportDateRangeStore(userDefaults: defaults)
    let range = try HemTestFixture.previousFullWeek()
    let startDate = try HemTestFixture.date("2026-06-10T09:00:00+01:00")
    let throughDate = try HemTestFixture.date("2026-06-12T09:00:00+01:00")

    store.save(startDate: startDate, throughDate: throughDate)

    let dates = store.load(defaultRange: range)
    XCTAssertEqual(dates.startDate, startDate)
    XCTAssertEqual(dates.throughDate, throughDate)
  }

  func testInvalidSavedDateRangeFallsBackToDefault() throws {
    let suiteName = UUID().uuidString
    let defaults = UserDefaults(suiteName: suiteName)!
    defer { defaults.removePersistentDomain(forName: suiteName) }
    let store = ExportDateRangeStore(userDefaults: defaults)
    let range = try HemTestFixture.previousFullWeek()
    let startDate = try HemTestFixture.date("2026-06-12T09:00:00+01:00")
    let throughDate = try HemTestFixture.date("2026-06-10T09:00:00+01:00")

    store.save(startDate: startDate, throughDate: throughDate)

    let dates = store.load(defaultRange: range)
    XCTAssertEqual(dates.startDate, range.start)
    XCTAssertEqual(
      dates.throughDate,
      Calendar.exportDefault.date(byAdding: .day, value: -1, to: range.end)
    )
  }
}

private final class MockExportHistoryStore: ExportHistoryStoring {
  var records: [ExportRecord]
  var payloads: [String: ExportPayload]
  var deletedPayloads: [String] = []

  init(records: [ExportRecord], payloads: [String: ExportPayload] = [:]) {
    self.records = records
    self.payloads = payloads
  }

  func loadRecords() throws -> [ExportRecord] {
    records
  }

  func saveRecords(_ records: [ExportRecord]) throws {
    self.records = records
  }

  func savePayload(_ payload: ExportPayload, named fileName: String) throws {
    payloads[fileName] = payload
  }

  func loadPayload(named fileName: String) throws -> ExportPayload {
    guard let payload = payloads[fileName] else {
      throw ExportCoordinatorError.recordNotFound
    }
    return payload
  }

  func deletePayload(named fileName: String) throws {
    deletedPayloads.append(fileName)
    payloads.removeValue(forKey: fileName)
  }
}

private struct MockHealthExportService: HealthExportServicing {
  let makePayloadHandler: (WeekRange, Set<ExportMetricCategory>) async throws -> ExportPayload

  func makePayload(
    for range: WeekRange,
    including metrics: Set<ExportMetricCategory>
  ) async throws -> ExportPayload {
    try await makePayloadHandler(range, metrics)
  }
}

private final class MockHTTPSession: HTTPSession {
  private let dataValue: Data
  private let responseValue: URLResponse
  private let delay: Duration?
  private(set) var requestCount = 0

  init(data: Data, response: URLResponse, delay: Duration? = nil) {
    dataValue = data
    responseValue = response
    self.delay = delay
  }

  func data(for request: URLRequest) async throws -> (Data, URLResponse) {
    requestCount += 1
    if let delay {
      try await Task.sleep(for: delay)
    }
    return (dataValue, responseValue)
  }
}
