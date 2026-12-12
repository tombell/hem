/** @jsxImportSource preact */
import type { Import } from "../data";
import { dateTime } from "../date-time";
import { DataTable } from "./data-table";
import { Empty } from "./empty";
import { Icon } from "./icons";

export function ImportsView({ rows }: { rows: Array<Import> }) {
  return rows.length ? (
    <section class="panel">
      <h2 class="font-hand text-3xl font-bold">
        <span class="underline-drawn [--ul:var(--color-marker-orange)]">Import history</span>
      </h2>
      <DataTable journal headings={["Imported", "Coverage", "Export timezone", "Generated"]}>
        {rows.map((row) => (
          <tr key={row.id}>
            <td data-label="Imported">
              <span>
                <Icon name="tick" class="mr-1 inline size-5 text-marker-green" />
                {dateTime(row.updatedAt)}
              </span>
            </td>
            <td data-label="Coverage">
              <span>
                {dateTime(row.range.start)}
                <br />
                to {dateTime(row.range.end)}
              </span>
            </td>
            <td data-label="Export timezone">{row.range.timeZone}</td>
            <td data-label="Generated">{dateTime(row.generatedAt)}</td>
          </tr>
        ))}
      </DataTable>
    </section>
  ) : (
    <Empty
      icon="imports"
      title="No imports cover these dates"
      text="Select another range to inspect your import history."
    />
  );
}
