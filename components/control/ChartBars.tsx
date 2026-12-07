/**
 * components/control/ChartBars.tsx
 * ─────────────────────────────────────────────────────────────────────────
 * Sparks Control — plain SVG bar chart (Phase 2). Other phases use
 * these exact props — do not change the prop names.
 *
 * Props: { data: { label: string; value: number }[] }
 * No chart library (the plan forbids adding one): bars are drawn
 * with plain SVG from the server-returned daily counts. An empty or
 * all-zero series shows "No data yet." instead of flat bars.
 */
export function ChartBars({ data }: { data: { label: string; value: number }[] }) {
  const max = data.reduce((highest, point) => Math.max(highest, point.value), 0);

  if (data.length === 0 || max === 0) {
    return (
      <p className="text-body py-6 text-center" style={{ color: "var(--color-gray-1)" }}>
        No data yet.
      </p>
    );
  }

  const width = 640;
  const height = 180;
  const labelHeight = 24;
  const topPadding = 24;
  const chartHeight = height - labelHeight - topPadding;
  const gap = 4;
  const barWidth = Math.max(2, (width - gap * (data.length - 1)) / data.length);

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="w-full"
      role="img"
      aria-label="Bar chart"
    >
      {data.map((point, index) => {
        const barHeight = Math.max(2, (point.value / max) * chartHeight);
        const x = index * (barWidth + gap);
        const y = topPadding + (chartHeight - barHeight);
        return (
          <g key={`${point.label}-${index}`}>
            <rect
              x={x}
              y={y}
              width={barWidth}
              height={barHeight}
              rx={3}
              fill="var(--color-blue)"
            />
            <text
              x={x + barWidth / 2}
              y={y - 6}
              textAnchor="middle"
              fontSize={11}
              fill="var(--color-gray-1)"
            >
              {point.value}
            </text>
            {index % Math.ceil(data.length / 10) === 0 ? (
              <text
                x={x + barWidth / 2}
                y={height - 6}
                textAnchor="middle"
                fontSize={11}
                fill="var(--color-gray-1)"
              >
                {point.label}
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}
