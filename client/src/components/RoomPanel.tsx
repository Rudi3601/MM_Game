import { useState } from 'react';
import type { RoomPlayer } from '@click-trading/shared';
import { send } from '../connection';
import { pnlClass, signed } from '../format';
import { useMe, useRunning, useStore } from '../store';

/** Who is here, how to invite more, and the score. */
export function RoomPanel() {
  const room = useStore(s => s.room);
  const session = useStore(s => s.session);
  const running = useRunning();
  const me = useMe();
  const [copied, setCopied] = useState(false);
  if (!room || room.solo) return null;

  const link = window.location.href;
  const copy = async () => {
    await navigator.clipboard.writeText(link);
    setCopied(true);
  };

  // Best score first, then those without one yet, in the order they joined.
  const score = (p: RoomPlayer) => p.sessionPnL ?? -Infinity;
  const players = [...room.players].sort((a, b) => score(a) === score(b) ? 0 : score(b) - score(a));
  const scored = players.some(p => p.sessionPnL !== null);
  const finished = session ? session.round - (running ? 1 : 0) : 0;

  const notes = (p: RoomPlayer) => [
    p === me && 'you',
    p.isHost && 'host',
    !p.connected ? 'offline' : running && !p.playing && 'watching',
    // A total over fewer rounds isn't a like-for-like comparison, so say so.
    scored && p.roundsPlayed < finished && `played ${p.roundsPlayed} of ${finished}`,
  ].filter(Boolean).join(', ');

  return (
    <section className="room">
      <h2>Room {room.code} <small>{room.players.length} of 100</small></h2>
      <div className="fields">
        <input readOnly aria-label="Invite link" value={link} onFocus={e => e.target.select()} />
        <button onClick={copy}>{copied ? 'Copied' : 'Copy link'}</button>
      </div>
      <label className="bots">
        <input type="checkbox" checked={room.botsEnabled} disabled={!me?.isHost || running}
          onChange={e => send({ type: 'SetBots', enabled: e.target.checked })} />
        Bots trade in this room
      </label>
      <div className="players">
        <table className="results">
          <thead>
            <tr><th>Player</th>{scored && !running && <th>This round</th>}{scored && <th>Session PnL</th>}</tr>
          </thead>
          <tbody>
            {players.map(p => (
              <tr key={p.name}>
                <td>{p.name}<small>{notes(p)}</small></td>
                {scored && !running && <td className={pnlClass(p.finalPnL)}>{signed(p.finalPnL)}</td>}
                {scored && <td className={pnlClass(p.sessionPnL)}>{signed(p.sessionPnL)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
