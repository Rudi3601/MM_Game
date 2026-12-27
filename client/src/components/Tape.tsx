import { showPrice } from '../format';
import { useStore } from '../store';

export function Tape() {
  const tape = useStore(s => s.tape);
  const contract = useStore(s => s.game?.contract);
  if (!contract) return null;
  return (
    <section className="tape">
      <h2>Trades</h2>
      {tape.length === 0 && <p className="hint">No trades yet.</p>}
      <ul>
        {tape.map(({ trade, yourSide }) => (
          <li key={trade.id}>
            <span className={trade.aggressorSide}>{trade.size} @ {showPrice(trade.price, contract)}</span>
            {yourSide && <span>You {yourSide === 'bid' ? 'bought' : 'sold'}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
