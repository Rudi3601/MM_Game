import { plain, pnlClass, signed } from '../format';
import { useStore } from '../store';

export function Position() {
  const p = useStore(s => s.position);
  const step = useStore(s => s.game?.contract.step);
  if (!p || !step) return null;
  return (
    <section>
      <h2>Position</h2>
      <dl>
        <div><dt>Units</dt><dd>{signed(p.position, 0)}</dd></div>
        <div><dt>Average price</dt><dd>{p.averagePrice === null ? '–' : plain(p.averagePrice * step)}</dd></div>
        <div><dt>Realized</dt><dd className={pnlClass(p.realizedPnL)}>{signed(p.realizedPnL)}</dd></div>
        <div><dt>Unrealized</dt><dd className={pnlClass(p.unrealizedPnL)}>{signed(p.unrealizedPnL)}</dd></div>
        <div><dt>Round PnL</dt><dd className={pnlClass(p.totalPnL)}>{signed(p.totalPnL)}</dd></div>
      </dl>
      {p.unrealizedPnL === null && <p className="hint">No two-sided market, so no value to show.</p>}
    </section>
  );
}
