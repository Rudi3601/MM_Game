import { useState } from 'react';
import { useAccount } from './auth';
import { useStore } from './store';
import { Cards } from './components/Cards';
import { Header } from './components/Header';
import { Ladder } from './components/Ladder';
import { Lobby } from './components/Lobby';
import { NextRound } from './components/NextRound';
import { Position } from './components/Position';
import { Profile } from './components/Profile';
import { RoomPanel } from './components/RoomPanel';
import { Scorecard } from './components/Scorecard';
import { Settlement } from './components/Settlement';
import { Tape } from './components/Tape';

export function App() {
  const connected = useStore(s => s.connected);
  const inRoom = useStore(s => s.room !== null);
  const settled = useStore(s => s.game?.phase === 'settlement');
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
            <NextRound />
            <RoomPanel />
            {/* The score comes first between rounds, and the cards during one. */}
            {settled && <Scorecard />}
            <Cards />
            <Position />
            {settled ? <Settlement /> : <Scorecard />}
            <Tape />
          </div>
        </main>
      )}
    </div>
  );
}
