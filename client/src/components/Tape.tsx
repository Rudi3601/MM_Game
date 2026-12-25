import { useStore } from '../store';

export function Tape() {
  const tape = useStore(s => s.tape);
  return (
    <section className="tape">
      <h2>Trades</h2>
      {tape.length === 0 && <p className="hint">No trades yet.</p>}
      <ul>
        {tape.map(({ trade, yourSide }) => (
          <li key={trade.id}>
            <span className={trade.aggressorSide}>{trade.size} @ {trade.price}</span>
            {yourSide && <span>You {yourSide === 'bid' ? 'bought' : 'sold'}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
