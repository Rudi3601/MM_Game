import type { GamePhase } from '@click-trading/shared';
import { leaveRoom, send } from '../connection';
import { useMe, useRunning, useStore } from '../store';

const LABELS: Record<GamePhase, string> = {
  waiting: 'Ready to start',
  trading: 'Trading open',
  revealing: 'Card revealed, trading closed',
  settlement: 'Settled',
};

export function Header() {
  const connected = useStore(s => s.connected);
  const replaced = useStore(s => s.replaced);
  const phase = useStore(s => s.game?.phase);
  const target = useStore(s => s.game?.contract.name);
  const seconds = useStore(s => s.game?.timerSeconds);
  const notice = useStore(s => s.notice);
  const running = useRunning();
  const me = useMe();

  if (!connected || !me || !phase) {
    return (
      <header>
        <h1>Click Trading</h1>
        {!connected && (
          <span className="phase">
            {replaced ? 'This game is open in another tab.'
              : 'Not connected. Is the server running? Retrying…'}
          </span>
        )}
      </header>
    );
  }

  const watching = running && !me.playing;
  return (
    <header>
      <h1>Click Trading</h1>
      <b>{target}</b>
      <span className="phase">{watching ? 'Watching. You play from the next game' : LABELS[phase]}</span>
      {running && <span className={`timer ${seconds! <= 5 ? 'urgent' : ''}`}>{seconds}s</span>}
      <span className="notice" role="status">{notice}</span>
      {!me.isHost
        ? !running && <span className="phase">Waiting for the host</span>
        : running
          ? <button onClick={() => send({ type: 'FastForward' })}>Skip ahead</button>
          : <button className="primary" onClick={() => send({ type: 'StartGame' })}>
              {phase === 'waiting' ? 'Start game' : 'New game'}
            </button>}
      <button onClick={leaveRoom}>Leave</button>
    </header>
  );
}
