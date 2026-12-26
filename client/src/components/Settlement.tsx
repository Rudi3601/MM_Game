import type { MsgGameResult } from '@click-trading/shared';
import { useAccount } from '../auth';
import { pnlClass, signed } from '../format';
import { useStore } from '../store';

export function Settlement() {
  const game = useStore(s => s.game);
  const result = useStore(s => s.result);
  const estimates = useStore(s => s.estimates);
  if (!game?.evHistory) return null;

  return (
    <section>
      <h2>Settled at {game.trueSum}</h2>
      {result && <Result result={result} />}
      <table className="results">
        <thead>
          <tr><th>Cards shown</th><th>True EV</th><th>Your EV</th><th>Off by</th></tr>
        </thead>
        <tbody>
          {game.evHistory.map((ev, shown) => {
            const guess = estimates[shown] ? Number(estimates[shown]) : null;
            return (
              <tr key={shown}>
                <td>{shown}</td>
                <td>{ev.toFixed(2)}</td>
                <td>{guess?.toFixed(2) ?? '–'}</td>
                <td>{signed(guess === null ? null : guess - ev)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

/** Where the player's PnL came from, and whether it went on their record. */
function Result({ result: { pnl, edge, record } }: { result: MsgGameResult }) {
  const canSignIn = useAccount(s => s.available);
  const luck = pnl - edge;
  return (
    <div className="result">
      <dl>
        <div><dt>Edge: your prices against the EV</dt><dd className={pnlClass(edge)}>{signed(edge)}</dd></div>
        <div><dt>Luck: how the cards then fell</dt><dd className={pnlClass(luck)}>{signed(luck)}</dd></div>
        <div><dt>Total PnL</dt><dd className={pnlClass(pnl)}>{signed(pnl)}</dd></div>
      </dl>
      <p className={record === 'failed' ? 'error' : 'hint'} role="status">
        {record === 'saving' && 'Saving to your record…'}
        {record === 'saved' && 'Saved to your record.'}
        {record === 'failed' && 'This game could not be saved to your record.'}
        {record === 'guest' && canSignIn && 'Not saved. Sign in from the lobby before a game starts to keep your results.'}
      </p>
    </div>
  );
}
