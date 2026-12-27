import { useState } from 'react';
import { useAccount } from './auth';
import { useStore } from './store';
import { Cards } from './components/Cards';
import { Header } from './components/Header';
import { Ladder } from './components/Ladder';
import { Lobby } from './components/Lobby';
import { Position } from './components/Position';
import { Profile } from './components/Profile';
import { RoomPanel } from './components/RoomPanel';
import { Settlement } from './components/Settlement';
import { Tape } from './components/Tape';

export function App() {
  const connected = useStore(s => s.connected);
  const inRoom = useStore(s => s.room !== null);
  const phase = useStore(s => s.game?.phase);
  const signedIn = useAccount(s => s.signedIn);
  const [wantsProfile, setWantsProfile] = useState(false);
  const showProfile = wantsProfile && signedIn && !inRoom;
  return (
    <div className="app">
      <Header />
      {showProfile && <Profile onClose={() => setWantsProfile(false)} />}
      {connected && !inRoom && !showProfile && <Lobby onProfile={() => setWantsProfile(true)} />}
      {inRoom && (
        <main>
          <Ladder />
          <div className="side">
            <RoomPanel />
            <Cards />
            <Position />
            {phase === 'settlement' && <Settlement />}
            <Tape />
          </div>
        </main>
      )}
    </div>
  );
}
