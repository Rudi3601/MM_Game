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
  const session = useStore(s => s.session);
  const phase = useStore(s => s.game?.phase);
  const target = useStore(s => s.game?.contract.name);
  const seconds = useStore(s => s.game?.timerSeconds);
  const notice = useStore(s => s.notice);
  const running = useRunning();
  const me = useMe();

  if (!connected || !me || !phase || !session) {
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

  const { round, rounds, next } = session;
  const lastRound = round === rounds;
  const status =
    running && !me.playing ? `Watching. You play from the next ${lastRound ? 'session' : 'round'}`
    : next ? `Settled. Next: ${next.contract.name}, in`
    : phase === 'settlement' && lastRound ? 'Session over'
    : LABELS[phase];
  // Between sessions there is no clock: the next one starts when the host says so.
  const idle = phase === 'waiting' || (phase === 'settlement' && lastRound);
  const timer = running ? seconds : next?.startsIn;
  return (
    <header>
      <h1>Click Trading</h1>
      <b>Round {round} of {rounds}: {target}</b>
      <span className="phase">{status}</span>
      {timer !== undefined && <span className={`timer ${timer <= 5 ? 'urgent' : ''}`}>{timer}s</span>}
      <span className="notice" role="status">{notice}</span>
      {idle && !me.isHost && <span className="phase">Waiting for the host</span>}
      {idle && me.isHost && (
        <button className="primary" onClick={() => send({ type: 'StartGame' })}>
          {phase === 'waiting' ? 'Start session' : 'New session'}
        </button>
      )}
      {running && me.isHost && <button onClick={() => send({ type: 'FastForward' })}>Skip ahead</button>}
      <button onClick={leaveRoom}>Leave</button>
    </header>
  );
}
