import { KeyboardEvent, PointerEvent, useLayoutEffect, useRef, useState } from 'react';
import { signed } from '../format';
import type { PlayerRecord } from '../profile';

const HEIGHT = 220;
const PAD = { top: 10, right: 46, bottom: 24, left: 52 };
const LABEL_GAP = 16; // closer than this, the two end labels would overlap

/** Running totals of edge and PnL, round by round. Edge is the line to watch. */
export function EdgeChart({ rounds }: { rounds: PlayerRecord['history'] }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [at, setAt] = useState<number | null>(null); // the round being pointed at

  useLayoutEffect(() => {
    const watcher = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    watcher.observe(box.current!);
    return () => watcher.disconnect();
  }, []);

  // Start from zero, then add one round at a time, oldest first.
  const points = [{ pnl: 0, edge: 0 }];
  for (const r of [...rounds].reverse()) {
    const last = points[points.length - 1];
    points.push({ pnl: last.pnl + r.pnl, edge: last.edge + r.edge });
  }
  const last = points.length - 1;
  const ticks = niceTicks(points.flatMap(p => [p.pnl, p.edge]));
  const [low, high] = [ticks[0], ticks[ticks.length - 1]];

  const right = Math.max(width - PAD.right, PAD.left + 1);
  const x = (i: number) => PAD.left + (i / last) * (right - PAD.left);
  const y = (v: number) =>
    PAD.top + ((high - v) / (high - low)) * (HEIGHT - PAD.top - PAD.bottom);
  const path = (key: 'pnl' | 'edge') =>
    points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[key]).toFixed(1)}`).join('');
  const labelEnds = Math.abs(y(points[last].pnl) - y(points[last].edge)) >= LABEL_GAP;

  const point = (e: PointerEvent<SVGSVGElement>) => {
    const from = e.clientX - e.currentTarget.getBoundingClientRect().left - PAD.left;
    const i = Math.round((from / (right - PAD.left)) * last);
    setAt(Math.min(last, Math.max(0, i)));
  };
  const step = (e: KeyboardEvent) => {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!by) return;
    e.preventDefault();
    setAt(i => Math.min(last, Math.max(0, (i ?? last) + by)));
  };

  return (
    <div className="chart" ref={box}>
      <p className="legend">
        <span><i className="edge" /> Edge</span>
        <span><i className="pnl" /> PnL (edge + luck)</span>
      </p>
      <svg width={width} height={HEIGHT} tabIndex={0} role="img"
        aria-label={`Running totals over ${last} rounds: edge ${signed(points[last].edge)}, PnL ${signed(points[last].pnl)}. Use the arrow keys to read each round.`}
        onPointerMove={point} onPointerDown={point} onPointerLeave={() => setAt(null)}
        onKeyDown={step} onFocus={() => setAt(i => i ?? last)} onBlur={() => setAt(null)}>
        {ticks.map(t => (
          <g key={t}>
            <line className={t === 0 ? 'zero' : 'grid'} x1={PAD.left} x2={right} y1={y(t)} y2={y(t)} />
            <text x={PAD.left - 8} y={y(t)} dy="0.32em" textAnchor="end">{t.toLocaleString()}</text>
          </g>
        ))}
        <text x={PAD.left} y={HEIGHT - 6}>Start</text>
        <text x={right} y={HEIGHT - 6} textAnchor="end">Round {last}</text>
        {at !== null && <line className="cross" x1={x(at)} x2={x(at)} y1={PAD.top} y2={HEIGHT - PAD.bottom} />}
        {(['pnl', 'edge'] as const).map(key => (
          <g key={key} className={key}>
            <path d={path(key)} />
            <circle r={4} cx={x(at ?? last)} cy={y(points[at ?? last][key])} />
            {labelEnds && (
              <text x={right + 8} y={y(points[last][key])} dy="0.32em">{key === 'pnl' ? 'PnL' : 'Edge'}</text>
            )}
          </g>
        ))}
      </svg>
      {at !== null && (
        <div className="tip" role="status"
          style={x(at) < width / 2 ? { left: x(at) + 12 } : { right: width - x(at) + 12 }}>
          <small>{at === 0 ? 'Start' : `After round ${at}`}</small>
          <div><i className="edge" /><b>{signed(points[at].edge)}</b> edge</div>
          <div><i className="pnl" /><b>{signed(points[at].pnl)}</b> PnL</div>
        </div>
      )}
    </div>
  );
}

/** About four round-numbered gridlines that cover every value and include zero. */
function niceTicks(values: number[]): number[] {
  const [min, max] = [Math.min(...values), Math.max(...values)];
  const rough = Math.max(max - min, 1) / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map(m => m * power).find(s => s >= rough)!;
  const [from, to] = [Math.floor(min / step), Math.max(Math.ceil(max / step), 1)];
  // Whole multiples, tidied so that 3 × 0.1 doesn't show as 0.30000000000000004.
  return Array.from({ length: to - from + 1 }, (_, i) => Number(((from + i) * step).toPrecision(12)));
}
