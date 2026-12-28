import type { RoundResult } from '@click-trading/shared';
import { useAccount } from '../auth';
import { plain, pnlClass, signed } from '../format';
import { useStore } from '../store';

export function Settlement() {
  const game = useStore(s => s.game);
  const result = useStore(s => s.results.find(r => r.round === s.session?.round));
  const estimates = useStore(s => s.estimates);
  if (!game?.evHistory || game.trueValue === null) return null;
  const { contract, evHistory, revealedCards, trueValue } = game;
  const early = evHistory.length < revealedCards.length;

  return (
    <section>
      <h2>{contract.name} settled at {plain(trueValue, 0)}</h2>
      {early && (
        <p className="hint">Ended early: after card {evHistory.length}, nothing could change the result.</p>
      )}
      {result && <Result result={result} />}
      <table className="results">
        <thead>
          <tr><th>Cards shown</th><th>True EV</th><th>Your EV</th><th>Off by</th></tr>
        </thead>
        <tbody>
          {evHistory.map((ev, shown) => {
            const guess = estimates[shown] ? Number(estimates[shown]) : null;
            return (
              <tr key={shown}>
                <td>{shown}</td>
                <td>{plain(ev)}</td>
                <td>{guess === null ? '–' : plain(guess)}</td>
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
function Result({ result: { pnl, edge, record } }: { result: RoundResult }) {
  const canSignIn = useAccount(s => s.available);
  const luck = pnl - edge;
  return (
    <div className="result">
      <dl>
        <div><dt>Edge: your prices against the EV</dt><dd className={pnlClass(edge)}>{signed(edge)}</dd></div>
        <div><dt>Luck: how the cards then fell</dt><dd className={pnlClass(luck)}>{signed(luck)}</dd></div>
        <div><dt>Round PnL</dt><dd className={pnlClass(pnl)}>{signed(pnl)}</dd></div>
      </dl>
      <p className={record === 'failed' ? 'error' : 'hint'} role="status">
        {record === 'saving' && 'Saving to your record…'}
        {record === 'saved' && 'Saved to your record.'}
        {record === 'failed' && 'This round could not be saved to your record.'}
        {record === 'guest' && canSignIn && 'Not saved. Sign in from the lobby before a round starts to keep your results.'}
      </p>
    </div>
  );
}
