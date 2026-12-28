import { useEffect, useState } from 'react';
import type { TargetId } from '@click-trading/shared';
import { plain, pnlClass, signed } from '../format';
import { loadProfile, type PlayerRecord, type Score, type SessionStats } from '../profile';
import { EdgeChart } from './EdgeChart';

// During a game you can't tell who is who. Here you can.
const BOTS: { [id: string]: string } = {
  bot_tight: 'Tight market maker',
  bot_mm: 'Market maker',
  bot_deep: 'Deep market maker',
  bot_noise: 'Noise taker',
  bot_informed: 'Informed taker',
};

const TARGETS: Record<TargetId, string> = {
  sum: 'Sum', max: 'Max', range: 'Range', red_minus_black: 'Red minus black', product: 'Product',
};

const perUnit = ({ edge, units }: Score) => signed(units ? edge / units : null);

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
      {record?.rounds === 0 && (
        <p className="hint">Nothing here yet. Rounds you play while signed in will appear here.</p>
      )}
      {record !== null && record.rounds > 0 && <Details record={record} />}
    </div>
  );
}

function Details({ record }: { record: PlayerRecord }) {
  const { rounds, pnl, edge, targets, opponents, history, sessions } = record;
  const luck = pnl - edge;
  return (
    <>
      <section>
        <dl className="totals">
          <div><dt>Rounds</dt><dd>{rounds.toLocaleString()}</dd></div>
          <div><dt>Edge</dt><dd className={pnlClass(edge)}>{signed(edge)}</dd></div>
          <div><dt>Luck</dt><dd className={pnlClass(luck)}>{signed(luck)}</dd></div>
          <div><dt>Total PnL</dt><dd className={pnlClass(pnl)}>{signed(pnl)}</dd></div>
          <div><dt>Edge per unit traded</dt><dd>{perUnit(record)}</dd></div>
        </dl>
        <p className="hint">
          Edge is how good your prices were against the EV. Luck is how the cards then fell. The
          more you play, the less luck matters.
        </p>
      </section>

      {history.length > 1 && (
        <section>
          <h2>Edge and PnL over time {rounds > history.length && <small>last {history.length} rounds</small>}</h2>
          <EdgeChart rounds={history} />
        </section>
      )}

      <section>
        <h2>By target</h2>
        <table className="results">
          <thead><tr><th>Target</th><th>Rounds</th><th>Edge per unit</th><th>PnL</th></tr></thead>
          <tbody>
            {targets.map(t => (
              <tr key={t.target}>
                <td>{TARGETS[t.target]}</td>
                <td>{t.rounds.toLocaleString()}</td>
                <td className={pnlClass(t.edge)}>{perUnit(t)}</td>
                <td className={pnlClass(t.pnl)}>{signed(t.pnl)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="hint">
          Your best prices are at the top. Edge per unit is the fair comparison, because it doesn't
          depend on how much you traded.
        </p>
      </section>

      <Sessions sessions={sessions} />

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
    </>
  );
}

/** Only sessions played from the first round to the last count here (Decision 28). */
function Sessions({ sessions: { full, unfinished, inProfit, pnl, edge, history } }: { sessions: SessionStats }) {
  return (
    <section>
      <h2>Full sessions {full > history.length && <small>last {history.length} listed</small>}</h2>
      {full > 0 && (
        <>
          <dl className="totals">
            <div><dt>Played</dt><dd>{full.toLocaleString()}</dd></div>
            <div><dt>Made money</dt><dd>{plain((100 * inProfit) / full, 0)}%</dd></div>
            <div><dt>Average edge</dt><dd className={pnlClass(edge)}>{signed(edge / full)}</dd></div>
            <div><dt>Average PnL</dt><dd className={pnlClass(pnl)}>{signed(pnl / full)}</dd></div>
          </dl>
          <div className="sessions">
            <table className="results">
              <thead><tr><th>Finished</th><th>Units</th><th>Edge</th><th>PnL</th></tr></thead>
              <tbody>
                {history.map(s => (
                  <tr key={s.id}>
                    <td>
                      {new Date(s.settledAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                      {!s.solo && <small>with friends</small>}
                    </td>
                    <td>{s.units.toLocaleString()}</td>
                    <td className={pnlClass(s.edge)}>{signed(s.edge)}</td>
                    <td className={pnlClass(s.pnl)}>{signed(s.pnl)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <p className="hint">
        {full === 0 && 'None yet. '}
        A session counts here once you have played every round of it while signed in.
      </p>
      {unfinished > 0 && (
        <p className="hint">
          Unfinished sessions left out: {unfinished.toLocaleString()}. The rounds you played in
          those still count everywhere else on this page.
        </p>
      )}
    </section>
  );
}
