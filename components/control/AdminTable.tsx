/**
 * components/control/AdminTable.tsx
 * ─────────────────────────────────────────────────────────────────────────
 * Sparks Control — shared table (Phase 2). Other phases use these
 * exact props — do not change the prop names.
 *
 * Props: { columns: string[]; rows: ReactNode[][]; emptyText?: string }
 * Real <table> semantics on tablet/PC; stacked cards on mobile.
 *
 * Mobile (<md): each row becomes one card — the first cell is the
 * card title and the rest are label/value rows — so nothing scrolls
 * sideways and nothing is squeezed. Tablet/PC: a real table inside
 * its own horizontal scroll container, with the first column frozen
 * (sticky + frosted background, the same treatment the hand-rolled
 * tables on Safety / Reports / Audit / Verification use) and a row
 * hover. Cells wrap instead of forcing one long line.
 */
import type { ReactNode } from "react";

/** Frosted background for a frozen first column, over the glass card. */
const STICKY_CELL: React.CSSProperties = {
  background: "rgba(255,255,255,0.85)",
  backdropFilter: "blur(20px)",
  WebkitBackdropFilter: "blur(20px)",
};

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
    <>
      {/* Mobile: stacked cards, one per row. */}
      <div className="md:hidden space-y-2">
        {rows.length === 0 ? (
          <p
            className="text-body px-3 py-6 text-center"
            style={{ color: "var(--color-gray-1)" }}
          >
            {emptyText}
          </p>
        ) : (
          rows.map((row, rowIndex) => (
            <div
              key={rowIndex}
              className="rounded-2xl px-4 py-3"
              style={{ background: "var(--color-gray-2)" }}
            >
              <div
                className="text-body font-semibold break-words"
                style={{ color: "var(--color-black)" }}
              >
                {row[0]}
              </div>
              {row.slice(1).map((cell, cellIndex) => (
                <div key={cellIndex} className="flex gap-3 mt-1.5">
                  <span
                    className="text-caption font-semibold flex-shrink-0 w-[84px] pt-0.5 break-words"
                    style={{ color: "var(--color-gray-1)" }}
                  >
                    {columns[cellIndex + 1]}
                  </span>
                  <span
                    className="text-body min-w-0 break-words"
                    style={{ color: "var(--color-black)" }}
                  >
                    {cell}
                  </span>
                </div>
              ))}
            </div>
          ))
        )}
      </div>

      {/* Tablet + PC: real table in its own scroll container. */}
      <div className="hidden md:block overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr>
              {columns.map((column, columnIndex) => (
                <th
                  key={column}
                  scope="col"
                  className={
                    columnIndex === 0
                      ? "sticky left-0 text-caption font-semibold px-3 py-2 whitespace-nowrap"
                      : "text-caption font-semibold px-3 py-2 whitespace-nowrap"
                  }
                  style={
                    columnIndex === 0
                      ? { color: "var(--color-gray-1)", ...STICKY_CELL }
                      : { color: "var(--color-gray-1)" }
                  }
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
                  className="border-t hover:bg-black/[0.03]"
                  style={{ borderColor: "var(--color-gray-2)" }}
                >
                  {row.map((cell, cellIndex) => (
                    <td
                      key={cellIndex}
                      className={
                        cellIndex === 0
                          ? "sticky left-0 text-body px-3 py-3 align-top break-words"
                          : "text-body px-3 py-3 align-top break-words"
                      }
                      style={
                        cellIndex === 0
                          ? { color: "var(--color-black)", ...STICKY_CELL }
                          : { color: "var(--color-black)" }
                      }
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
    </>
  );
}
