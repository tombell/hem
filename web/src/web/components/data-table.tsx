/** @jsxImportSource preact */
import type { ComponentChildren } from "preact";

export function DataTable({
  journal = false,
  headings,
  children,
}: {
  journal?: boolean;
  headings: Array<string>;
  children: ComponentChildren;
}) {
  return (
    <div class="mt-3 overflow-x-auto">
      <table class={`w-full border-collapse ${journal ? "journal" : ""}`}>
        <thead>
          <tr>
            {headings.map((heading) => (
              <th key={heading} scope="col">
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
