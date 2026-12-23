import { useStore } from '../store';

const PLAYER_ID = 'player';

export function Tape() {
  const tape = useStore(s => s.tape);
  return (
    <section className="tape">
      <h2>Trades</h2>
      {tape.length === 0 && <p className="hint">No trades yet.</p>}
      <ul>
        {tape.map(t => {
          const involved = t.aggressorId === PLAYER_ID || t.passiveId === PLAYER_ID;
          // The passive side always did the opposite of the aggressor.
          const youBought = (t.aggressorId === PLAYER_ID) === (t.aggressorSide === 'bid');
          return (
            <li key={t.id}>
              <span className={t.aggressorSide}>{t.size} @ {t.price}</span>
              {involved && <span>You {youBought ? 'bought' : 'sold'}</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
