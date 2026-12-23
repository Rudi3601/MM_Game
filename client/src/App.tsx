import { useStore } from './store';
import { Cards } from './components/Cards';
import { Header } from './components/Header';
import { Ladder } from './components/Ladder';
import { Position } from './components/Position';
import { Settlement } from './components/Settlement';
import { Tape } from './components/Tape';

export function App() {
  const phase = useStore(s => s.game?.phase);
  return (
    <div className="app">
      <Header />
      <main>
        <Ladder />
        <div className="side">
          <Cards />
          <Position />
          {phase === 'settlement' && <Settlement />}
          <Tape />
        </div>
      </main>
    </div>
  );
}
