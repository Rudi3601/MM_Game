import { useEffect, useState } from 'react';
import { pnlClass, signed } from '../format';
import { loadProfile, type PlayerRecord } from '../profile';
import { EdgeChart } from './EdgeChart';

// During a game you can't tell who is who. Here you can.
const BOTS: { [id: string]: string } = {
  bot_tight: 'Tight market maker',
  bot_mm: 'Market maker',
  bot_deep: 'Deep market maker',
  bot_noise: 'Noise taker',
  bot_informed: 'Informed taker',
};

/** The player's own record. Nobody else can see it (Decision 25). */
export function Profile({ onClose }: { onClose: () => void }) {
  const [record, setRecord] = useState<PlayerRecord | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    loadProfile().then(setRecord, err => {
      console.error('Could not load the record:', err);
      setFailed(true);
    });
  }, []);

  return (
    <div className="profile">
      <div className="account">
        <h2>Your record <small>Only you can see this</small></h2>
        <button onClick={onClose}>Back</button>
      </div>
      {failed && (
        <p className="error" role="alert">Could not load your record. Refresh the page and try again.</p>
      )}
      {!record && !failed && <p className="hint" role="status">Loading…</p>}
      {record?.games === 0 && (
        <p className="hint">No games yet. Games you play while signed in will appear here.</p>
      )}
      {record !== null && record.games > 0 && <Details record={record} />}
    </div>
  );
}

function Details({ record: { games, pnl, edge, units, opponents, history } }: { record: PlayerRecord }) {
  const luck = pnl - edge;
  const all = games === history.length;
  return (
    <>
      <section>
        <dl className="totals">
          <div><dt>Games</dt><dd>{games.toLocaleString()}</dd></div>
          <div><dt>Edge</dt><dd className={pnlClass(edge)}>{signed(edge)}</dd></div>
          <div><dt>Luck</dt><dd className={pnlClass(luck)}>{signed(luck)}</dd></div>
          <div><dt>Total PnL</dt><dd className={pnlClass(pnl)}>{signed(pnl)}</dd></div>
          <div><dt>Edge per unit traded</dt><dd>{signed(units ? edge / units : null)}</dd></div>
        </dl>
        <p className="hint">
          Edge is how good your prices were against the EV. Luck is how the cards then fell. The
          more you play, the less luck matters.
        </p>
      </section>

      {history.length > 1 && (
        <section>
          <h2>Edge and PnL over time {!all && <small>last {history.length} games</small>}</h2>
          <EdgeChart games={history} />
        </section>
      )}

      {opponents.length > 0 && (
        <section>
          <h2>Who you traded with</h2>
          <table className="results">
            <thead><tr><th>Trader</th><th>Units</th><th>Edge</th><th>PnL</th></tr></thead>
            <tbody>
              {opponents.map(o => (
                <tr key={o.name ?? ''}>
                  <td>{o.name === null ? 'Other people' : BOTS[o.name] ?? o.name}</td>
                  <td>{o.units.toLocaleString()}</td>
                  <td className={pnlClass(o.edge)}>{signed(o.edge)}</td>
                  <td className={pnlClass(o.pnl)}>{signed(o.pnl)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section>
        <h2>Games {!all && <small>last {history.length}</small>}</h2>
        <table className="results">
          <thead><tr><th>Finished</th><th>Units</th><th>Edge</th><th>PnL</th></tr></thead>
          <tbody>
            {history.map(g => (
              <tr key={g.id}>
                <td>
                  {new Date(g.settledAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                  {!g.solo && <small>with friends</small>}
                </td>
                <td>{g.units}</td>
                <td className={pnlClass(g.edge)}>{signed(g.edge)}</td>
                <td className={pnlClass(g.pnl)}>{signed(g.pnl, 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}
