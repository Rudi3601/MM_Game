import { useState } from 'react';
import type { RoomPlayer } from '@click-trading/shared';
import { send } from '../connection';
import { pnlClass, signed } from '../format';
import { useMe, useRunning, useStore } from '../store';

/** Who is here, how to invite more, and the results once a game settles. */
export function RoomPanel() {
  const room = useStore(s => s.room);
  const settled = useStore(s => s.game?.phase === 'settlement');
  const running = useRunning();
  const me = useMe();
  const [copied, setCopied] = useState(false);
  if (!room || room.solo) return null;

  const link = window.location.href;
  const copy = async () => {
    await navigator.clipboard.writeText(link);
    setCopied(true);
  };

  // Best result first once settled; otherwise the order people joined.
  const players = settled
    ? [...room.players].sort((a, b) => (b.finalPnL ?? -Infinity) - (a.finalPnL ?? -Infinity))
    : room.players;

  const status = (p: RoomPlayer) =>
    !p.connected ? 'offline'
    : running && !p.playing ? 'watching'
    : '';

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
      <ul>
        {players.map(p => (
          <li key={p.name}>
            <span>{p.name} <small>{[p === me && 'you', p.isHost && 'host'].filter(Boolean).join(', ')}</small></span>
            {p.finalPnL !== null
              ? <span className={pnlClass(p.finalPnL)}>{signed(p.finalPnL)}</span>
              : <span className="hint">{status(p)}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
