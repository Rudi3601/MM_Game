import { plain } from '../format';
import { setEstimate, useStore } from '../store';

const SUITS = { hearts: '♥', diamonds: '♦', clubs: '♣', spades: '♠' };

export function Cards() {
  const game = useStore(s => s.game);
  const estimates = useStore(s => s.estimates);
  if (!game) return null;

  const { contract, soFar } = game;
  const shown = game.revealedCards.length;

  return (
    <section>
      <h2>{contract.name} <small>A = 1, J = 11, Q = 12, K = 13, one deck</small></h2>
      <p className="rule">{contract.rule}</p>
      <div className="cards">
        {game.revealedCards.map((card, i) => (
          <div key={i} className={`card ${card.suit}`}>{card.rank}{SUITS[card.suit]}</div>
        ))}
        {Array.from({ length: game.hiddenCount }, (_, i) => (
          <div key={`hidden${i}`} className="card hidden" aria-label="Hidden card" />
        ))}
      </div>
      <p>{contract.name} so far: <b>{soFar === null ? '–' : plain(soFar, 0)}</b></p>
      {game.phase === 'trading' && (
        <label className="estimate">
          Your EV for the final result
          <input
            type="number" step="any"
            value={estimates[shown] ?? ''}
            onChange={e => setEstimate(shown, e.target.value)}
          />
        </label>
      )}
    </section>
  );
}
