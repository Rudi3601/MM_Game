import { setEstimate, useStore } from '../store';

const SUITS = { hearts: '♥', diamonds: '♦', clubs: '♣', spades: '♠' };

export function Cards() {
  const game = useStore(s => s.game);
  const estimates = useStore(s => s.estimates);
  if (!game) return null;

  const shown = game.revealedCards.length;
  const shownSum = game.revealedCards.reduce((sum, card) => sum + card.value, 0);

  return (
    <section>
      <h2>Cards <small>A = 1, J = 11, Q = 12, K = 13, one deck</small></h2>
      <div className="cards">
        {game.revealedCards.map((card, i) => (
          <div key={i} className={`card ${card.suit}`}>{card.rank}{SUITS[card.suit]}</div>
        ))}
        {Array.from({ length: game.hiddenCount }, (_, i) => (
          <div key={`hidden${i}`} className="card hidden" aria-label="Hidden card" />
        ))}
      </div>
      <p>Shown so far: <b>{shownSum}</b></p>
      {game.phase === 'trading' && (
        <label className="estimate">
          Your EV for the final sum
          <input
            type="number" step="0.01" placeholder="e.g. 36.5"
            value={estimates[shown] ?? ''}
            onChange={e => setEstimate(shown, e.target.value)}
          />
        </label>
      )}
    </section>
  );
}
