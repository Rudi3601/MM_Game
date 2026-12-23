import type { GamePhase } from '@click-trading/shared';
import { send } from '../connection';
import { useStore } from '../store';

const LABELS: Record<GamePhase, string> = {
  waiting: 'Ready to start',
  trading: 'Trading open',
  revealing: 'Card revealed, trading closed',
  settlement: 'Settled',
};

export function Header() {
  const connected = useStore(s => s.connected);
  const phase = useStore(s => s.game?.phase);
  const seconds = useStore(s => s.game?.timerSeconds);
  const notice = useStore(s => s.notice);

  if (!connected || !phase) {
    return (
      <header>
        <h1>Click Trading</h1>
        <span className="phase">Not connected. Is the server running? Retrying…</span>
      </header>
    );
  }

  const running = phase === 'trading' || phase === 'revealing';
  return (
    <header>
      <h1>Click Trading</h1>
      <span className="phase">{LABELS[phase]}</span>
      {running && <span className={`timer ${seconds! <= 5 ? 'urgent' : ''}`}>{seconds}s</span>}
      <span className="notice" role="status">{notice}</span>
      {running
        ? <button onClick={() => send({ type: 'FastForward' })}>Skip ahead</button>
        : <button className="primary" onClick={() => send({ type: 'StartGame' })}>
            {phase === 'waiting' ? 'Start game' : 'New game'}
          </button>}
    </header>
  );
}
