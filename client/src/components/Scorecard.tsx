import type { RoundResult } from '@click-trading/shared';
import { useAccount } from '../auth';
import { pnlClass, signed } from '../format';
import { useStore } from '../store';

const total = (results: RoundResult[], key: 'edge' | 'pnl') =>
  results.reduce((sum, r) => sum + r[key], 0);

/** Whether a finished session went on the player's record as a full one (Decision 28). */
function verdict(results: RoundResult[], rounds: number): string | null {
  const saved = results.filter(r => r.record === 'saved').length;
  if (saved === 0 || results.some(r => r.record === 'saving')) return null;
  return saved === rounds
    ? `All ${rounds} rounds saved, so this counts as a full session on your record.`
    : `${saved} of ${rounds} rounds saved, so this won't count as a full session on your record.`;
}

/** The player's own session so far, round by round. */
export function Scorecard() {
  const results = useStore(s => s.results);
  const session = useStore(s => s.session);
  const settled = useStore(s => s.game?.phase === 'settlement');
  const signedIn = useAccount(s => s.signedIn);
  if (!session) return null;
  const { round: current, rounds } = session;
  if (results.length === 0) {
    return (
      <section>
        <h2>Your session</h2>
        <p className="hint">
          {rounds} rounds, each with a different target. Your PnL adds up across them.
          {signedIn && ' Play them all for a full session on your record.'}
        </p>
      </section>
    );
  }

  const row = (edge: number, pnl: number) => (
    <>
      <td>{signed(edge)}</td>
      <td>{signed(pnl - edge)}</td>
      <td className={pnlClass(pnl)}>{signed(pnl)}</td>
    </>
  );
  const note = settled && current === rounds ? verdict(results, rounds) : null;
  return (
    <section>
      <h2>Your session</h2>
      <table className="results">
        <thead>
          <tr><th>Round</th><th>Edge</th><th>Luck</th><th>PnL</th></tr>
        </thead>
        <tbody>
          {results.map(({ round, target, edge, pnl, record }) => (
            <tr key={round}>
              <td>{round}. {target}{record === 'failed' && <small className="error">not saved</small>}</td>
              {row(edge, pnl)}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr><td>Total</td>{row(total(results, 'edge'), total(results, 'pnl'))}</tr>
        </tfoot>
      </table>
      {note && <p className="hint">{note}</p>}
    </section>
  );
}
