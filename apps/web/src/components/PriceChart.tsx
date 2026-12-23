import React, { useId } from 'react';
import type { MarketChartPoint } from '@wallet/shared';

export function PriceChart({ points, height = 220 }: { points: MarketChartPoint[]; height?: number }) {
  const gradientId = useId();
  if (!points || points.length < 2) {
    return (
      <div style={{ padding: 28, textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>
        Price history is currently unavailable
      </div>
    );
  }

  const width = 700;
  const prices = points.map((p) => p.price);
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const range = max - min || 1;

  const coords = points.map((p, idx) => {
    const x = (idx / (points.length - 1)) * width;
    const y = height - ((p.price - min) / range) * (height - 24) - 12;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const isUp = prices[prices.length - 1]! >= prices[0]!;
  const stroke = isUp ? '#047857' : '#dc2626';

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      style={{ width: '100%', height, display: 'block' }}
      role="img"
      aria-label="Price trend chart"
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={stroke} stopOpacity="0.22" />
          <stop offset="100%" stopColor={stroke} stopOpacity="0.0" />
        </linearGradient>
      </defs>
      <polygon
        fill={`url(#${gradientId})`}
        points={`0,${height} ${coords.join(' ')} ${width},${height}`}
      />
      <polyline fill="none" stroke={stroke} strokeWidth="2.5" points={coords.join(' ')} />
    </svg>
  );
}
