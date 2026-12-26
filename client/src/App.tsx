import { useStore } from './store';
import { Cards } from './components/Cards';
import { Header } from './components/Header';
import { Ladder } from './components/Ladder';
import { Lobby } from './components/Lobby';
import { Position } from './components/Position';
import { RoomPanel } from './components/RoomPanel';
import { Settlement } from './components/Settlement';
import { Tape } from './components/Tape';

export function App() {
  const connected = useStore(s => s.connected);
  const inRoom = useStore(s => s.room !== null);
  const phase = useStore(s => s.game?.phase);
  return (
    <div className="app">
      <Header />
      {connected && !inRoom && <Lobby />}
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
