/**
 * components/control/AdminTable.tsx
 * ─────────────────────────────────────────────────────────────────────────
 * Sparks Control — shared table (Phase 2). Other phases use these
 * exact props — do not change the prop names.
 *
 * Props: { columns: string[]; rows: ReactNode[][]; emptyText?: string }
 * Real <table> semantics. The wrapper scrolls horizontally on mobile
 * instead of squeezing the columns. An empty list renders one row
 * with emptyText, never a blank table.
 */
import type { ReactNode } from "react";

export function AdminTable({
  columns,
  rows,
  emptyText = "Nothing here yet.",
}: {
  columns: string[];
  rows: ReactNode[][];
  emptyText?: string;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left border-collapse">
        <thead>
          <tr>
            {columns.map((column) => (
              <th
                key={column}
                scope="col"
                className="text-caption font-semibold px-3 py-2 whitespace-nowrap"
                style={{ color: "var(--color-gray-1)" }}
              >
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td
                colSpan={columns.length}
                className="text-body px-3 py-6 text-center"
                style={{ color: "var(--color-gray-1)" }}
              >
                {emptyText}
              </td>
            </tr>
          ) : (
            rows.map((row, rowIndex) => (
              <tr
                key={rowIndex}
                className="border-t"
                style={{ borderColor: "var(--color-gray-2)" }}
              >
                {row.map((cell, cellIndex) => (
                  <td
                    key={cellIndex}
                    className="text-body px-3 py-3 whitespace-nowrap"
                    style={{ color: "var(--color-black)" }}
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
