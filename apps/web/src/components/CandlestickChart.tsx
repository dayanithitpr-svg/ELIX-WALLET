import React, { useMemo, useState } from 'react';
import type { CandleTimeframe, OhlcvCandle } from '@wallet/shared';

export function formatChartPrice(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (value >= 1000) {
    return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  if (value >= 1) {
    return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  }
  return value.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 6 });
}

export function formatChartVolume(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '—';
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(2)}K`;
  return value.toFixed(2);
}

function formatAxisTime(tsMs: number, timeframe: CandleTimeframe): string {
  const d = new Date(tsMs);
  if (timeframe === '1d' || timeframe === '1w') {
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function CandlestickChart({
  candles,
  timeframe,
  symbol,
  venueLabel,
  height = 360,
}: {
  candles: OhlcvCandle[];
  timeframe: CandleTimeframe;
  symbol: string;
  venueLabel: string;
  height?: number;
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const visibleCandles = useMemo(() => {
    if (!candles || candles.length === 0) return [];
    // Show up to the latest 96 bars so candlesticks and volume bars remain crisp
    return candles.slice(-96);
  }, [candles]);

  if (visibleCandles.length === 0) {
    return (
      <div
        className="card-subtle"
        style={{ padding: 36, textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}
      >
        No verified candlestick history available for {symbol} on {timeframe}.
      </div>
    );
  }

  const width = 920;
  const padLeft = 14;
  const padRight = 84;
  const padTop = 14;
  const priceHeight = Math.round(height * 0.68);
  const volumeTop = padTop + priceHeight + 12;
  const volumeHeight = Math.max(44, height - volumeTop - 26);
  const plotWidth = width - padLeft - padRight;

  const lows = visibleCandles.map((c) => c.low);
  const highs = visibleCandles.map((c) => c.high);
  const rawMin = Math.min(...lows);
  const rawMax = Math.max(...highs);
  const padPrice = (rawMax - rawMin || rawMax * 0.01 || 1) * 0.06;
  const minPrice = Math.max(0, rawMin - padPrice);
  const maxPrice = rawMax + padPrice;
  const priceSpan = maxPrice - minPrice || 1;

  const maxVol = Math.max(...visibleCandles.map((c) => c.volume), 1);

  const priceToY = (p: number) =>
    padTop + priceHeight - ((p - minPrice) / priceSpan) * priceHeight;

  const step = plotWidth / visibleCandles.length;
  const bodyWidth = Math.max(2, Math.min(10, step * 0.66));

  const latestCandle = visibleCandles[visibleCandles.length - 1]!;
  const activeIdx =
    hoveredIdx !== null && hoveredIdx >= 0 && hoveredIdx < visibleCandles.length
      ? hoveredIdx
      : visibleCandles.length - 1;
  const activeCandle = visibleCandles[activeIdx]!;
  const activeChangePct =
    activeCandle.open > 0
      ? ((activeCandle.close - activeCandle.open) / activeCandle.open) * 100
      : 0;
  const activeBullish = activeCandle.close >= activeCandle.open;

  const priceGridLines = [0, 0.25, 0.5, 0.75, 1].map((ratio) => {
    const val = maxPrice - ratio * priceSpan;
    const y = padTop + ratio * priceHeight;
    return { val, y };
  });

  const timeTickCount = Math.min(5, visibleCandles.length);
  const timeTicks = Array.from({ length: timeTickCount }, (_, i) => {
    const idx =
      timeTickCount === 1
        ? 0
        : Math.round((i / (timeTickCount - 1)) * (visibleCandles.length - 1));
    const x = padLeft + idx * step + step / 2;
    return { idx, x, label: formatAxisTime(visibleCandles[idx]!.timestamp, timeframe) };
  });

  const latestY = priceToY(latestCandle.close);
  const latestBullish = latestCandle.close >= latestCandle.open;

  return (
    <div className="candle-chart-shell">
      <div className="candle-ohlc-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <strong style={{ fontSize: 13 }}>{symbol}</strong>
          <span className="badge badge-neutral" style={{ fontSize: 11, padding: '2px 7px' }}>
            {timeframe.toUpperCase()}
          </span>
          <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{venueLabel}</span>
          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            {new Date(activeCandle.timestamp).toLocaleString()}
          </span>
        </div>

        <div className="candle-ohlc-values mono">
          <span>
            O <strong>{formatChartPrice(activeCandle.open)}</strong>
          </span>
          <span>
            H <strong>{formatChartPrice(activeCandle.high)}</strong>
          </span>
          <span>
            L <strong>{formatChartPrice(activeCandle.low)}</strong>
          </span>
          <span>
            C <strong>{formatChartPrice(activeCandle.close)}</strong>
          </span>
          <span style={{ color: activeBullish ? 'var(--success)' : 'var(--danger)', fontWeight: 700 }}>
            {activeChangePct >= 0 ? '+' : ''}
            {activeChangePct.toFixed(2)}%
          </span>
          <span>
            Vol <strong>{formatChartVolume(activeCandle.volume)}</strong>
          </span>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: '100%', height: 'auto', display: 'block', touchAction: 'pan-y' }}
        role="img"
        aria-label={`${symbol} ${timeframe} candlestick and volume chart`}
        onMouseLeave={() => setHoveredIdx(null)}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          if (!rect.width) return;
          const svgX = ((e.clientX - rect.left) / rect.width) * width;
          const relX = svgX - padLeft;
          if (relX < 0 || relX > plotWidth) {
            setHoveredIdx(null);
            return;
          }
          const idx = Math.max(0, Math.min(visibleCandles.length - 1, Math.floor(relX / step)));
          setHoveredIdx(idx);
        }}
      >
        {/* Horizontal price grid */}
        {priceGridLines.map((g, i) => (
          <g key={i}>
            <line
              x1={padLeft}
              x2={width - padRight}
              y1={g.y}
              y2={g.y}
              stroke="var(--border)"
              strokeDasharray="3 4"
            />
            <text
              x={width - padRight + 8}
              y={g.y + 4}
              fill="var(--text-muted)"
              fontSize="11"
              className="mono"
            >
              {formatChartPrice(g.val)}
            </text>
          </g>
        ))}

        {/* Volume area divider */}
        <line
          x1={padLeft}
          x2={width - padRight}
          y1={volumeTop - 4}
          y2={volumeTop - 4}
          stroke="var(--border)"
        />

        {/* Candles + Volume bars */}
        {visibleCandles.map((c, idx) => {
          const cx = padLeft + idx * step + step / 2;
          const isUp = c.close >= c.open;
          const color = isUp ? '#059669' : '#dc2626';
          const yHigh = priceToY(c.high);
          const yLow = priceToY(c.low);
          const yOpen = priceToY(c.open);
          const yClose = priceToY(c.close);
          const bodyTop = Math.min(yOpen, yClose);
          const bodyH = Math.max(1.5, Math.abs(yClose - yOpen));

          const volH = c.volume > 0 ? Math.max(2, (c.volume / maxVol) * volumeHeight) : 0;
          const volY = volumeTop + volumeHeight - volH;
          const isHovered = hoveredIdx === idx;

          return (
            <g key={c.timestamp}>
              {isHovered && (
                <line
                  x1={cx}
                  x2={cx}
                  y1={padTop}
                  y2={volumeTop + volumeHeight}
                  stroke="var(--border-strong)"
                  strokeDasharray="2 3"
                />
              )}
              <line x1={cx} x2={cx} y1={yHigh} y2={yLow} stroke={color} strokeWidth="1.25" />
              <rect
                x={cx - bodyWidth / 2}
                y={bodyTop}
                width={bodyWidth}
                height={bodyH}
                rx={1}
                fill={color}
                opacity={isHovered ? 1 : 0.92}
              />
              {volH > 0 && (
                <rect
                  x={cx - bodyWidth / 2}
                  y={volY}
                  width={bodyWidth}
                  height={volH}
                  rx={1}
                  fill={color}
                  opacity={isHovered ? 0.65 : 0.35}
                />
              )}
            </g>
          );
        })}

        {/* Latest price dashed reference line & badge */}
        <line
          x1={padLeft}
          x2={width - padRight}
          y1={latestY}
          y2={latestY}
          stroke={latestBullish ? '#059669' : '#dc2626'}
          strokeWidth="1"
          strokeDasharray="4 4"
        />
        <rect
          x={width - padRight + 4}
          y={latestY - 10}
          width={padRight - 8}
          height={20}
          rx={5}
          fill={latestBullish ? '#059669' : '#dc2626'}
        />
        <text
          x={width - padRight + 8}
          y={latestY + 4}
          fill="#ffffff"
          fontSize="10.5"
          fontWeight="700"
          className="mono"
        >
          {formatChartPrice(latestCandle.close)}
        </text>

        {/* Bottom time axis */}
        {timeTicks.map((t) => (
          <text
            key={t.idx}
            x={t.x}
            y={height - 6}
            textAnchor="middle"
            fill="var(--text-muted)"
            fontSize="10.5"
            className="mono"
          >
            {t.label}
          </text>
        ))}
      </svg>
    </div>
  );
}
