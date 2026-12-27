-- =============================================================================
-- server/db/002_profile.sql
--
-- A signed-in player's own record. Run it once in Supabase, after 001_games.sql.
--
-- WHO CAN DO WHAT (Decision 25):
--   The tables stay closed to browsers. They can call this one function, which
--   works out who is asking from their sign-in and takes no other input, so
--   there is no way to even ask for somebody else's record.
--
-- NAMES ARE LEFT OUT:
--   Bots are listed by name. Everybody else is added up as one group (a null
--   name), because trades are anonymous during a game (Decision 21), and because
--   a name typed in the lobby isn't an identity: two different people can both
--   be "Ben".
-- =============================================================================

begin;

create function public.my_profile() returns jsonb
language sql stable security definer set search_path = '' as $$
  with mine as (
    select t.game_id, t.trader, t.pnl, t.edge, t.units, g.solo, g.settled_at, g.true_value, g.evs
    from public.game_traders t
    join public.games g on g.id = t.game_id
    where t.user_id = (select auth.uid()) -- from the sign-in, so it can't be faked
  ),
  -- My side of each of my trades: size is + when I bought and - when I sold.
  fills as (
    select m.*, x.seller as opponent, x.size as signed, x.price, x.cards_shown
    from mine m join public.trades x on x.game_id = m.game_id and x.buyer = m.trader
    union all
    select m.*, x.buyer, -x.size, x.price, x.cards_shown
    from mine m join public.trades x on x.game_id = m.game_id and x.seller = m.trader
  ),
  opponents as (
    select
      case when o.is_bot then o.name end as name,
      sum(f.signed * (f.true_value - f.price)) as pnl,
      sum(f.signed * ((f.evs->>f.cards_shown)::double precision - f.price)) as edge,
      sum(abs(f.signed)) as units
    from fills f
    join public.game_traders o on o.game_id = f.game_id and o.trader = f.opponent
    group by 1
  ),
  recent as (
    select * from mine order by settled_at desc, game_id limit 200
  )
  select jsonb_build_object(
    'games', (select count(*) from mine),
    'pnl',   (select coalesce(sum(pnl), 0) from mine),
    'edge',  (select coalesce(sum(edge), 0) from mine),
    'units', (select coalesce(sum(units), 0) from mine),
    'opponents', (
      select coalesce(jsonb_agg(to_jsonb(o) order by o.pnl desc), '[]') from opponents o
    ),
    'history', ( -- newest first
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', r.game_id, 'settledAt', r.settled_at, 'solo', r.solo,
        'pnl', r.pnl, 'edge', r.edge, 'units', r.units
      ) order by r.settled_at desc, r.game_id), '[]') from recent r
    )
  );
$$;

revoke all on function public.my_profile() from public, anon;
grant execute on function public.my_profile() to authenticated;

commit;
