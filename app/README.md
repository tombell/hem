<p align="center">
    <img src="../docs/hem.png" alt="Hem" width="600">
</p>

# Hem

Hem is an iOS app for exporting HealthKit data to your own [Hem Web](../web/README.md) instance.

## Export contract

Hem exports Hem Web schema version 1. Quantity samples, category samples, sleep samples, and workouts include their stable HealthKit UUID as `id`. The `id` field remains optional when decoding so exports queued by older app versions can still be retried.

The export source contains both display metadata and a stable `deviceIdentifier`. Hem generates this identifier once and stores it in Keychain; changing the iPhone name does not create a new Hem Web source. Existing Hem Web data keyed by device name is not migrated automatically, so the first export with this app version can appear as a new source.

Dates use strict RFC 3339 timestamps with the export time zone's offset. Daily metric dates use `YYYY-MM-DD`. Samples, sleep, and workouts belong to the export range containing their start, so a record that crosses midnight is exported once and can end after the range. Daily metrics include each day's share of samples that cross midnight.

Hem Web must accept records that end after the range, so update it before the app. Hem Web never deletes records on import, so records deleted from Apple Health stay on the server.

## Import results

Hem requires the typed Hem Web import response:

```json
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
```

`created`, `duplicate`, and `replaced` are all successful imports. Export history and diagnostics show the server import ID/status and normalized fact counts separately from the app's local day/record counts.

## Large exports

Hem Web rejects import bodies over 5 MiB by default. Hem cuts a larger export in half by date until each part is under 5 MB, and sends the parts in order. A single day that is too large is cut within the day. Each part is a separate import on the server, but the export stays one entry in history, showing the last import ID and the total counts.

If a part fails with a retryable error, the whole export is queued. The retry sends every part again, and Hem Web reports those it already has as duplicates. A server configured with a lower limit can still return HTTP 413.

## Since Last Success

Each metric has a checkpoint, the date up to which it has been exported without a gap. A successful export moves the checkpoints of its own metrics forward, but only if it starts at or before them. Exporting yesterday after missing a week leaves the checkpoint before that week.

Since Last Success exports from the earliest checkpoint among the selected metrics to the start of today. It starts two days early to include Apple Watch data that synced late.

## Failures and retries

- Transient URL errors, HTTP 429, and HTTP 5xx retain the encoded payload and queue it for retry.
- A 429 `Retry-After` delay is persisted; automatic queue drain will not retry that export early.
- HTTP 400, 401, and 413 are permanent failures and are not automatically queued. The app shows payload, authentication, or size guidance.
- Settings continue to verify the configured bearer token with the authenticated `/apple-health/import/test` endpoint. Hem does not preflight every export.
- An export interrupted while sending, such as when iOS closes the app, is queued and sent again.
- Queued exports are sent, oldest first, when the app opens and when a Shortcut runs. A Shortcut queues its own export first, so it is not lost if iOS stops the Shortcut early.
- Diagnostics never include the bearer token or request payload.

## Development

Run the repository gates with:

```sh
make format
make lint
make test
make build
```

The response fixtures in `HemTests/Fixtures/HemWeb` mirror Hem Web's `/openapi.json` import response schema.

## Releasing to TestFlight

Builds go to TestFlight for internal testing through [fastlane](https://fastlane.tools). Ruby is pinned in `mise.toml` and fastlane in `Gemfile.lock`.

### One-time setup

1. In App Store Connect, go to Users and Access → Integrations → App Store Connect API and create a team key with the App Manager or Admin role. Download the `.p8` file (it can only be downloaded once) and keep it outside the repository.
2. Export the key details, for example in `~/.config/fish/config.fish`:

   ```fish
   set -gx APP_STORE_CONNECT_API_KEY_KEY_ID <key id>
   set -gx APP_STORE_CONNECT_API_KEY_ISSUER_ID <issuer id>
   set -gx APP_STORE_CONNECT_API_KEY_KEY_FILEPATH ~/.appstoreconnect/AuthKey_<key id>.p8
   ```

   In CI, set `APP_STORE_CONNECT_API_KEY_KEY` to the key contents instead of a file path.
3. Install the tools:

   ```fish
   mise install
   bundle install
   ```

4. In TestFlight, make sure the internal testing group has automatic distribution turned on, so new builds reach testers without a manual step.

### Uploading a build

```fish
make beta
```

`make beta` requires a clean git tree. It runs the tests, builds a signed App Store export (automatic signing, with `-allowProvisioningUpdates` authenticated by the API key), and uploads it. The "What to Test" notes are the commit subjects under `app/` since the last `app/beta/*` tag. After a successful upload, the commit is tagged `app/beta/<version>-<build>` (for example `app/beta/1.2-10`) and the tag is pushed.

`bundle exec fastlane test` runs the same tests as `make test` through fastlane.

### Versions

- **Build number:** TestFlight is the source of truth. Each beta uses the latest TestFlight build number + 1. The bump is made only for the build and discarded afterwards, so `CURRENT_PROJECT_VERSION` in the project is a placeholder and is never committed.
- **Marketing version:** bump `MARKETING_VERSION` by hand in its own commit when starting a new version.

## Release check

HealthKit can represent samples where `startDate == endDate`; Hem preserves those timestamps and does not invent a duration. Before release, inspect a real-device export for instant quantity/category samples. If present, Hem Web must accept `end >= start` for sample intervals.
