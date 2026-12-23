import { signed } from '../format';
import { useStore } from '../store';

export function Settlement() {
  const game = useStore(s => s.game);
  const estimates = useStore(s => s.estimates);
  if (!game?.evHistory) return null;

  return (
    <section>
      <h2>Settled at {game.trueSum}</h2>
      <table className="results">
        <thead>
          <tr><th>Cards shown</th><th>True EV</th><th>Your EV</th><th>Off by</th></tr>
        </thead>
        <tbody>
          {game.evHistory.map((ev, shown) => {
            const guess = estimates[shown] ? Number(estimates[shown]) : null;
            return (
              <tr key={shown}>
                <td>{shown}</td>
                <td>{ev.toFixed(2)}</td>
                <td>{guess?.toFixed(2) ?? '–'}</td>
                <td>{signed(guess === null ? null : guess - ev)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
