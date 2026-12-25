import { useEffect, useMemo, useRef, useState } from 'react';
import { formatChartTime, formatPercent, formatPrice, formatSignedChange } from '@/domain/format';
import { alignChartSeriesPoints, isChartSeriesStale } from '@/domain/pricing';
import {
  computeSessionBands,
  sessionShortLabel,
  shouldAttributeTransitionToNextSession,
} from '@/domain/sessions';
import { buildChartTimeline } from '@/domain/timeline';
import {
  CHART_RANGES,
  type AssetClass,
  type ChartPoint,
  type ChartRange,
  type ChartSeries,
  type DataMode,
  type Quote,
  type TimezoneMode,
  type TradingSession,
} from '@/domain/types';

interface PriceChartProps {
  series: ChartSeries;
  expectedSymbol: string;
  dataMode?: DataMode;
  referenceQuote?: Quote;
  assetClass: AssetClass;
  activeRange: ChartRange;
  showExtendedBands: boolean;
  timezoneMode: TimezoneMode;
  loading?: boolean;
  onRangeChange: (range: ChartRange) => void;
  onToggleExtendedBands: (next: boolean) => void;
}

const DESKTOP_SVG_W = 760;
const MOBILE_SVG_W = 500;
const SVG_H = 290;
const PAD_RIGHT = 14;
const PAD_TOP = 26;
const PAD_BOTTOM = 30;
const PLOT_H = SVG_H - PAD_TOP - PAD_BOTTOM;

interface PlottedPoint {
  point: ChartPoint;
  x: number;
  y: number;
}

interface PathSegment {
  session: TradingSession;
  linePath: string;
  areaPath: string;
}

function niceStep(span: number, targetTicks = 4): number {
  if (!Number.isFinite(span) || span <= 0) return 1;
  const raw = span / targetTicks;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  let step = 1;
  if (norm >= 5) step = 5;
  else if (norm >= 2) step = 2;
  return step * mag;
}

function buildSegments(
  plotted: readonly PlottedPoint[],
  range: ChartRange,
  isEquityLike: boolean,
  baselineY: number,
): PathSegment[] {
  if (plotted.length === 0) return [];

  if (range !== '1D' || !isEquityLike) {
    const line = plotted.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    const first = plotted[0]!;
    const last = plotted[plotted.length - 1]!;
    const area = `${line} L${last.x.toFixed(1)},${baselineY.toFixed(1)} L${first.x.toFixed(1)},${baselineY.toFixed(1)} Z`;
    return [{ session: 'regular', linePath: line, areaPath: area }];
  }

  const rawPoints = plotted.map((p) => p.point);
  const segments: PathSegment[] = [];
  let segStart = 0;

  while (segStart < plotted.length) {
    const session = plotted[segStart]!.point.session;
    let segEnd = segStart;
    while (segEnd + 1 < plotted.length && plotted[segEnd + 1]!.point.session === session) {
      segEnd++;
    }
    // Bridge seamlessly across session transitions without letting an outgoing session swallow
    // a single stitched overnight tick (or multi-bar gap into overnight).
    const leadFromPrev = segStart > 0 && shouldAttributeTransitionToNextSession(rawPoints, segStart);
    const nextTakesTransition =
      segEnd + 1 < plotted.length && shouldAttributeTransitionToNextSession(rawPoints, segEnd + 1);
    const startIdx = leadFromPrev ? segStart - 1 : segStart;
    const endIdx = nextTakesTransition ? segEnd : Math.min(plotted.length - 1, segEnd + 1);
    const slice = plotted.slice(startIdx, endIdx + 1);
    if (slice.length >= 2) {
      const line = slice.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
      const first = slice[0]!;
      const last = slice[slice.length - 1]!;
      const area = `${line} L${last.x.toFixed(1)},${baselineY.toFixed(1)} L${first.x.toFixed(1)},${baselineY.toFixed(1)} Z`;
      segments.push({ session, linePath: line, areaPath: area });
    }
    segStart = segEnd + 1;
  }

  return segments;
}

export function PriceChart({
  series,
  expectedSymbol,
  dataMode,
  referenceQuote,
  assetClass,
  activeRange,
  showExtendedBands,
  timezoneMode,
  loading = false,
  onRangeChange,
  onToggleExtendedBands,
}: PriceChartProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [isCompactViewport, setIsCompactViewport] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 640px)').matches
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 640px)');
    const onChange = (e: MediaQueryListEvent) => setIsCompactViewport(e.matches);
    setIsCompactViewport(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const svgW = isCompactViewport ? MOBILE_SVG_W : DESKTOP_SVG_W;

  const isStaleSeries = isChartSeriesStale(series, expectedSymbol, activeRange, loading, dataMode);
  const isEquityLike = assetClass === 'equity' || assetClass === 'etf';
  const showSessionView = activeRange === '1D' && isEquityLike;
  const isSampleFallbackChart =
    !isStaleSeries &&
    series.source === 'demo' &&
    (dataMode === 'worker' || (referenceQuote !== undefined && referenceQuote.source !== 'demo'));

  // Align chart reference close (1D) and final live tick (1D & multi-day) with the active quote
  // when both come from the same source so headline percentage, stats, and chart direction agree.
  const alignedQuote =
    !isStaleSeries &&
    referenceQuote &&
    referenceQuote.symbol === series.symbol &&
    referenceQuote.source === series.source
      ? referenceQuote
      : undefined;

  const effectivePrevClose =
    activeRange === '1D' &&
    alignedQuote &&
    Number.isFinite(alignedQuote.previousClose) &&
    alignedQuote.previousClose > 0
      ? alignedQuote.previousClose
      : series.previousClose;

  const refLabelPrefix =
    series.source === 'kraken' ? 'UTC open' : assetClass === 'crypto' ? '24h ref' : 'Prev close';

  const alignedPoints = useMemo(() => {
    if (isStaleSeries) return [];
    return alignChartSeriesPoints(series, alignedQuote);
  }, [isStaleSeries, series, alignedQuote]);

  const regularUnavailable =
    showSessionView &&
    !showExtendedBands &&
    !isStaleSeries &&
    alignedPoints.filter((p) => p.session === 'regular').length < 2;

  const visiblePoints = useMemo(() => {
    if (isStaleSeries) return [];
    if (!showSessionView || showExtendedBands) return alignedPoints;
    const regularOnly = alignedPoints.filter((p) => p.session === 'regular');
    return regularOnly.length >= 2 ? regularOnly : [];
  }, [isStaleSeries, alignedPoints, showSessionView, showExtendedBands]);

  const geometry = useMemo(() => {
    if (visiblePoints.length === 0) {
      return null;
    }

    const timeline = buildChartTimeline(visiblePoints, activeRange, assetClass);

    let minPrice = Infinity;
    let maxPrice = -Infinity;
    for (const pt of visiblePoints) {
      if (pt.price < minPrice) minPrice = pt.price;
      if (pt.price > maxPrice) maxPrice = pt.price;
    }
    if (activeRange === '1D' && Number.isFinite(effectivePrevClose) && effectivePrevClose > 0) {
      minPrice = Math.min(minPrice, effectivePrevClose);
      maxPrice = Math.max(maxPrice, effectivePrevClose);
    }

    const rawSpan = Math.max(maxPrice - minPrice, maxPrice * 0.004, 0.01);
    const pad = rawSpan * 0.14;
    const yMin = minPrice - pad;
    const yMax = maxPrice + pad;
    const ySpan = yMax - yMin;

    const padLeft = maxPrice >= 10_000 ? 74 : maxPrice >= 1_000 ? 64 : 58;
    const plotW = svgW - padLeft - PAD_RIGHT;

    const toX = (ts: number) => padLeft + timeline.toNormalized(ts) * plotW;
    const toY = (price: number) => PAD_TOP + (1 - (price - yMin) / ySpan) * PLOT_H;

    const plotted: PlottedPoint[] = visiblePoints.map((point, idx) => ({
      point,
      x: padLeft + (timeline.positions[idx]! / timeline.totalSpan) * plotW,
      y: toY(point.price),
    }));

    const step = niceStep(ySpan, 4);
    const firstTick = Math.ceil(yMin / step) * step;
    const yTicks: { value: number; y: number }[] = [];
    for (let v = firstTick; v <= yMax + step * 0.001; v += step) {
      const y = toY(v);
      if (y >= PAD_TOP - 2 && y <= PAD_TOP + PLOT_H + 2) {
        yTicks.push({ value: v, y });
      }
    }

    const maxXTicks = Math.min(isCompactViewport ? 4 : 5, visiblePoints.length);
    const minTickGapPx = isCompactViewport ? 56 : 68;
    const xTicks: { timestamp: number; x: number }[] = [];
    if (maxXTicks === 1) {
      xTicks.push({ timestamp: plotted[0]!.point.timestamp, x: plotted[0]!.x });
    } else if (maxXTicks >= 2) {
      const first = plotted[0]!;
      const last = plotted[plotted.length - 1]!;
      xTicks.push({ timestamp: first.point.timestamp, x: first.x });
      let lastAcceptedX = first.x;
      const seenTickIndices = new Set<number>([0, plotted.length - 1]);
      for (let i = 1; i < maxXTicks - 1; i++) {
        const targetX = padLeft + (i / (maxXTicks - 1)) * plotW;
        let lo = 0;
        let hi = plotted.length - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (plotted[mid]!.x < targetX) lo = mid + 1;
          else hi = mid;
        }
        let best = lo;
        if (lo > 0 && Math.abs(plotted[lo - 1]!.x - targetX) < Math.abs(plotted[lo]!.x - targetX)) {
          best = lo - 1;
        }
        if (seenTickIndices.has(best)) continue;
        const candidate = plotted[best]!;
        if (candidate.x - lastAcceptedX < minTickGapPx || last.x - candidate.x < minTickGapPx) {
          continue;
        }
        seenTickIndices.add(best);
        lastAcceptedX = candidate.x;
        xTicks.push({ timestamp: candidate.point.timestamp, x: candidate.x });
      }
      xTicks.push({ timestamp: last.point.timestamp, x: last.x });
    }

    const prevCloseY =
      activeRange === '1D' && Number.isFinite(effectivePrevClose) && effectivePrevClose > 0
        ? toY(effectivePrevClose)
        : null;

    const segments = buildSegments(plotted, activeRange, isEquityLike, PAD_TOP + PLOT_H);

    const bands =
      showSessionView && showExtendedBands
        ? computeSessionBands(visiblePoints)
            .filter((b) => b.session !== 'regular' && b.session !== 'continuous')
            .map((b) => {
              const x1 = Math.max(padLeft, toX(b.startTime));
              const x2 = Math.min(padLeft + plotW, toX(b.endTime));
              return { session: b.session, x: x1, width: Math.max(0, x2 - x1) };
            })
            .filter((b) => b.width > 2)
        : [];

    const closureDividers = timeline.breaks
      .map((brk) => ({
        x: padLeft + brk.position * plotW,
        beforeTimestamp: brk.beforeTimestamp,
        afterTimestamp: brk.afterTimestamp,
      }))
      .filter((divider) => divider.x > padLeft + 2 && divider.x < padLeft + plotW - 2);

    const firstPrice = activeRange === '1D' ? effectivePrevClose : visiblePoints[0]!.price;
    const lastPrice = visiblePoints[visiblePoints.length - 1]!.price;
    const isPositive = lastPrice >= firstPrice;

    return {
      padLeft,
      plotted,
      yTicks,
      xTicks,
      prevCloseY,
      segments,
      bands,
      closureDividers,
      hasClosureBreaks: timeline.breaks.length > 0,
      isPositive,
      lastPoint: plotted[plotted.length - 1]!,
    };
  }, [
    visiblePoints,
    activeRange,
    assetClass,
    effectivePrevClose,
    isEquityLike,
    showSessionView,
    showExtendedBands,
    svgW,
    isCompactViewport,
  ]);

  const safeHoverIdx =
    hoverIdx !== null && geometry && hoverIdx >= 0 && hoverIdx < geometry.plotted.length ? hoverIdx : null;
  const inspected = safeHoverIdx !== null && geometry ? geometry.plotted[safeHoverIdx]! : null;

  const updateHoverFromClientX = (clientX: number) => {
    const svg = svgRef.current;
    if (!svg || !geometry || geometry.plotted.length === 0) return;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((clientX - rect.left) / rect.width) * svgW;
    let lo = 0;
    let hi = geometry.plotted.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (geometry.plotted[mid]!.x < svgX) lo = mid + 1;
      else hi = mid;
    }
    let best = lo;
    if (lo > 0) {
      const dPrev = Math.abs(geometry.plotted[lo - 1]!.x - svgX);
      const dCurr = Math.abs(geometry.plotted[lo]!.x - svgX);
      if (dPrev < dCurr) best = lo - 1;
    }
    setHoverIdx(best);
  };

  const trendColor = geometry?.isPositive ? 'var(--color-up)' : 'var(--color-down)';
  const gradId = `area-grad-${expectedSymbol.replace(/[^a-zA-Z0-9]/g, '')}-${activeRange}`;
  const ovnGradId = `ovn-grad-${expectedSymbol.replace(/[^a-zA-Z0-9]/g, '')}-${activeRange}`;

  const rangeBaselinePrice =
    activeRange === '1D'
      ? effectivePrevClose
      : visiblePoints.length > 0
        ? visiblePoints[0]!.price
        : effectivePrevClose;

  const inspectedDelta =
    inspected && rangeBaselinePrice > 0
      ? {
          change: inspected.point.price - rangeBaselinePrice,
          pct: ((inspected.point.price - rangeBaselinePrice) / rangeBaselinePrice) * 100,
        }
      : null;

  const include1DWeekday = activeRange === '1D' && Boolean(geometry?.hasClosureBreaks);

  return (
    <section className="chart-section" aria-label="Interactive price chart">
      <div className="chart-toolbar">
        <div className="range-tabs" role="tablist" aria-label="Chart time range">
          {CHART_RANGES.map((range) => (
            <button
              key={range}
              type="button"
              role="tab"
              aria-selected={activeRange === range}
              className={`range-tab ${activeRange === range ? 'range-tab--active' : ''}`}
              onClick={() => {
                setHoverIdx(null);
                onRangeChange(range);
              }}
            >
              {range}
            </button>
          ))}
        </div>

        {(showSessionView || isSampleFallbackChart) && (
          <div className="session-controls">
            {isSampleFallbackChart && (
              <span
                className="source-tag source-tag--demo"
                data-testid="chart-fallback-badge"
                title="Live chart data is unavailable; displaying offline sample curve"
              >
                Sample chart
              </span>
            )}
            {showSessionView && (
              <button
                type="button"
                className={`session-mode-btn ${showExtendedBands ? 'session-mode-btn--active' : ''}`}
                onClick={() => onToggleExtendedBands(!showExtendedBands)}
                aria-pressed={showExtendedBands}
                title="Toggle full 24-hour session timeline vs regular hours only"
              >
                {showExtendedBands ? '24h Sessions: On' : 'Regular Only'}
              </button>
            )}
          </div>
        )}
      </div>

      {showSessionView && showExtendedBands && (
        <div className="chart-legend" aria-label="Trading sessions legend">
          <span className="legend-item">
            <span className="legend-swatch legend-swatch--pre" />
            Pre-market
          </span>
          <span className="legend-item">
            <span className="legend-swatch legend-swatch--regular" style={{ background: trendColor }} />
            Regular (9:30a–4p ET)
          </span>
          <span className="legend-item">
            <span className="legend-swatch legend-swatch--post" />
            After-hours
          </span>
          <span className="legend-item">
            <span className="legend-swatch legend-swatch--overnight" />
            Overnight 23/5 (8p–4a ET)
          </span>
        </div>
      )}

      <div className={`chart-frame ${loading && !isStaleSeries ? 'chart-frame--loading' : ''}`}>
        {inspected && !isStaleSeries && (
          <div
            className="chart-tooltip"
            style={
              isCompactViewport
                ? undefined
                : {
                    left: `${Math.min(78, Math.max(22, (inspected.x / svgW) * 100))}%`,
                  }
            }
            data-testid="chart-tooltip"
          >
            <strong>
              {formatPrice(inspected.point.price, assetClass)} {series.currency}
            </strong>
            {inspectedDelta && (
              <span className={inspectedDelta.change >= 0 ? 'text-up' : 'text-down'}>
                {formatSignedChange(inspectedDelta.change, assetClass, inspected.point.price)} (
                {formatPercent(inspectedDelta.pct, { signed: true })})
              </span>
            )}
            <span className="chart-tooltip__meta">
              {formatChartTime(inspected.point.timestamp, activeRange, timezoneMode, {
                includeWeekday: include1DWeekday,
                includeMinutes: activeRange === '5D',
              })}
              {showSessionView ? ` · ${sessionShortLabel(inspected.point.session)}` : ''}
            </span>
          </div>
        )}

        {isStaleSeries ? (
          <div className="chart-loading" role="status" aria-busy="true" data-testid="chart-loading">
            Loading {expectedSymbol} {activeRange} chart…
          </div>
        ) : regularUnavailable ? (
          <div className="chart-empty" data-testid="chart-regular-empty">
            <p>No regular-session points are available in this 1D feed yet.</p>
            <button type="button" className="secondary-btn" onClick={() => onToggleExtendedBands(true)}>
              Show 24h Sessions
            </button>
          </div>
        ) : geometry ? (
          <svg
            ref={svgRef}
            className="chart-svg"
            viewBox={`0 0 ${svgW} ${SVG_H}`}
            role="img"
            aria-label={`${series.symbol} ${activeRange} price chart`}
            onPointerMove={(e) => updateHoverFromClientX(e.clientX)}
            onPointerDown={(e) => updateHoverFromClientX(e.clientX)}
            onPointerLeave={() => setHoverIdx(null)}
          >
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={trendColor} stopOpacity="0.22" />
                <stop offset="100%" stopColor={trendColor} stopOpacity="0.01" />
              </linearGradient>
              <linearGradient id={ovnGradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--color-overnight)" stopOpacity="0.22" />
                <stop offset="100%" stopColor="var(--color-overnight)" stopOpacity="0.02" />
              </linearGradient>
            </defs>

            {/* Session shading bands on 1D */}
            {geometry.bands.map((band, idx) => (
              <g key={`${band.session}-${idx}`}>
                <rect
                  x={band.x}
                  y={PAD_TOP}
                  width={band.width}
                  height={PLOT_H}
                  className={`chart-band chart-band--${band.session}`}
                />
                {band.width >= (isCompactViewport ? 38 : 48) &&
                  (() => {
                    const label =
                      band.session === 'overnight'
                        ? 'OVERNIGHT 23/5'
                        : band.session === 'pre'
                          ? 'PRE'
                          : 'AFTER';
                    const alignEnd = band.session === 'overnight' && band.x + 104 > svgW - PAD_RIGHT;
                    const labelX = alignEnd
                      ? Math.min(band.x + band.width - 4, svgW - PAD_RIGHT - 2)
                      : band.x + 6;
                    return (
                      <text
                        x={labelX}
                        y={PAD_TOP + 12}
                        textAnchor={alignEnd ? 'end' : 'start'}
                        className={`chart-band-label chart-band-label--${band.session}`}
                      >
                        {label}
                      </text>
                    );
                  })()}
              </g>
            ))}

            {/* Horizontal grid lines & Y axis labels */}
            {geometry.yTicks.map((tick) => (
              <g key={tick.value}>
                <line
                  x1={geometry.padLeft}
                  x2={svgW - PAD_RIGHT}
                  y1={tick.y}
                  y2={tick.y}
                  className="chart-grid-line"
                />
                <text x={geometry.padLeft - 8} y={tick.y + 4} textAnchor="end" className="chart-axis-text">
                  {formatPrice(tick.value, assetClass)}
                </text>
              </g>
            ))}

            {/* Collapsed market closure / session break dividers */}
            {geometry.closureDividers.map((divider, idx) => (
              <line
                key={`${divider.beforeTimestamp}-${divider.afterTimestamp}-${idx}`}
                x1={divider.x}
                x2={divider.x}
                y1={PAD_TOP}
                y2={PAD_TOP + PLOT_H}
                className="chart-closure-divider"
                data-testid="chart-closure-divider"
              />
            ))}

            {/* Dotted reference close line */}
            {geometry.prevCloseY !== null && (
              <g>
                <line
                  x1={geometry.padLeft}
                  x2={svgW - PAD_RIGHT}
                  y1={geometry.prevCloseY}
                  y2={geometry.prevCloseY}
                  className="chart-prev-close"
                />
                <text
                  x={svgW - PAD_RIGHT - 2}
                  y={Math.max(PAD_TOP + 14, geometry.prevCloseY - 6)}
                  textAnchor="end"
                  className="chart-prev-close-label"
                >
                  {refLabelPrefix} {formatPrice(effectivePrevClose, assetClass)}
                </text>
              </g>
            )}

            {/* Multi-session curves */}
            {geometry.segments.map((seg, idx) => {
              const isOvn = seg.session === 'overnight';
              const isExt = seg.session === 'pre' || seg.session === 'post';
              const stroke = isOvn ? 'var(--color-overnight)' : isExt ? 'var(--color-extended)' : trendColor;
              const fill = isOvn ? `url(#${ovnGradId})` : isExt ? 'none' : `url(#${gradId})`;

              return (
                <g key={`${seg.session}-${idx}`}>
                  {fill !== 'none' && <path d={seg.areaPath} fill={fill} />}
                  <path
                    d={seg.linePath}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={isExt ? 1.8 : 2.3}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                </g>
              );
            })}

            {/* Live endpoint dot */}
            <circle
              cx={geometry.lastPoint.x}
              cy={geometry.lastPoint.y}
              r={4.2}
              fill={
                geometry.lastPoint.point.session === 'overnight' && showSessionView
                  ? 'var(--color-overnight)'
                  : trendColor
              }
              stroke="var(--bg-page)"
              strokeWidth={2}
            />

            {/* Interactive crosshair */}
            {inspected && (
              <g>
                <line
                  x1={inspected.x}
                  x2={inspected.x}
                  y1={PAD_TOP}
                  y2={PAD_TOP + PLOT_H}
                  className="chart-crosshair"
                />
                <circle
                  cx={inspected.x}
                  cy={inspected.y}
                  r={5.5}
                  fill={
                    inspected.point.session === 'overnight' && showSessionView
                      ? 'var(--color-overnight)'
                      : trendColor
                  }
                  stroke="var(--bg-page)"
                  strokeWidth={2.2}
                />
              </g>
            )}

            {/* X axis labels */}
            {geometry.xTicks.map((tick, idx) => (
              <text
                key={`${tick.timestamp}-${idx}`}
                x={tick.x}
                y={SVG_H - 8}
                textAnchor={idx === 0 ? 'start' : idx === geometry.xTicks.length - 1 ? 'end' : 'middle'}
                className="chart-axis-text"
              >
                {formatChartTime(tick.timestamp, activeRange, timezoneMode, {
                  includeWeekday: include1DWeekday,
                })}
              </text>
            ))}
          </svg>
        ) : (
          <div className="chart-empty">No chart points available.</div>
        )}
      </div>
    </section>
  );
}
