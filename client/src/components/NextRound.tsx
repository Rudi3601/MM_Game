import { send } from '../connection';
import { plain, showPrice } from '../format';
import { useMe, useStore } from '../store';

/** During a break: what comes next, and the host's button to start it early. */
export function NextRound() {
  const session = useStore(s => s.session);
  const isHost = useMe()?.isHost;
  if (!session?.next) return null;
  const { contract } = session.next;
  const { name, rule, step, minPrice, maxPrice } = contract;

  // The button is here rather than in the header, where "Skip ahead" was a moment
  // ago: one click too many there would have skipped the results.
  return (
    <section>
      <h2>Next, round {session.round + 1}: {name}</h2>
      <p className="rule">{rule}</p>
      <p className="hint">
        Prices from {showPrice(minPrice, contract)} to {showPrice(maxPrice, contract)}, in steps
        of {plain(step, step < 1 ? 2 : 0)}
      </p>
      {isHost && <p><button className="primary" onClick={() => send({ type: 'StartGame' })}>Start now</button></p>}
    </section>
  );
}
