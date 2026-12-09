# Dashboard

`apps/web` is a Preact, TypeScript, and Tailwind CSS single-page app built with Vite and served by the server at `/dashboard/`.

## Data loading

API requests use Nano Stores Query with the Preact Nano Stores bindings. Each connection has its own in-memory cache, cleared on disconnect. Changing filters cancels pending requests; Refresh invalidates the current query and source list.

## Data semantics

Daily metric dates remain as exported. Timestamp filters use the browser's timezone and include the entire final calendar day. Sleep records are grouped by night (records starting before local midday belong to the previous evening) and laid out by stage on a shared timeline, with overlaps shown separately; no nightly duration total is inferred. Mixed units appear as separate metric series, and missing records appear as gaps, not zero. The overview cards show the latest recorded value within the selected range, not a period total.

## Manual testing

Connect, switch sources and date ranges, inspect missing days in a chart and its values table, visit workouts/sleep/imports, then disconnect. Check the layout on a narrow screen and navigate filters and tables with the keyboard.
