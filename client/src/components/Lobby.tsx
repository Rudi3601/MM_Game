import { useState } from 'react';
import { useAccount } from '../auth';
import { createRoom, joinRoom, roomInAddress } from '../connection';
import { useStore } from '../store';
import { Account } from './Account';

const NAME_KEY = 'name';
const MAX_NAME = 20; // the server's limit

/** The first screen: play alone, open a room, or join a friend's. */
export function Lobby({ onProfile }: { onProfile: () => void }) {
  const notice = useStore(s => s.notice);
  // What they typed, now or last time. Until then, suggest their first name.
  const [typed, setTyped] = useState(() => localStorage.getItem(NAME_KEY));
  const suggested = useAccount(s => s.name?.split(' ')[0].slice(0, MAX_NAME));
  const name = typed ?? suggested ?? '';
  const [code, setCode] = useState(roomInAddress);
  const invited = roomInAddress() !== '';
  const named = name.trim() !== '';

  const go = (request: () => void) => {
    if (named) localStorage.setItem(NAME_KEY, name.trim());
    request();
  };
  const create = (solo: boolean) => go(() => createRoom(name.trim() || 'You', solo));
  const join = () => go(() => joinRoom(code.trim(), name.trim()));

  const joinForm = (
    <form onSubmit={e => { e.preventDefault(); join(); }}>
      <h2>Join a friend's room</h2>
      <div className="fields">
        <input aria-label="Room code" placeholder="Room code" maxLength={6} autoComplete="off"
          value={code} onChange={e => setCode(e.target.value.toUpperCase())} />
        <button className={invited ? 'primary' : ''} disabled={!named || code.trim() === ''}>
          Join room
        </button>
      </div>
    </form>
  );

  return (
    <section className="lobby">
      <Account onProfile={onProfile} />
      <label>Your name
        <input maxLength={MAX_NAME} autoComplete="nickname" autoFocus value={name}
          onChange={e => setTyped(e.target.value)} />
      </label>
      <p className="notice" role="status">{notice}</p>

      {invited && joinForm}
      <div>
        <h2>Single player</h2>
        <button className={invited ? '' : 'primary'} onClick={() => create(true)}>
          Play against the bots
        </button>
      </div>
      <div>
        <h2>Play with friends</h2>
        <button disabled={!named} onClick={() => create(false)}>Create a room</button>
        {!named && <p className="hint">Enter your name to create or join a room.</p>}
      </div>
      {!invited && joinForm}
    </section>
  );
}
