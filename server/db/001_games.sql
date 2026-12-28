-- =============================================================================
-- server/db/001_games.sql
--
-- Finished games: one row per game, one per trader in it, one per trade. A game
-- is one round of a session, and is saved as soon as it settles.
--
-- Run it once, in the Supabase dashboard: SQL Editor > New query > paste > Run.
-- Later changes go in new numbered files (002_...), so the order is always clear.
--
-- WHO CAN DO WHAT:
--   Browsers can neither read nor write these tables yet. Row level security is
--   on with no policies, which means "nobody". Only the game server can add a
--   game, by calling save_game() with the secret key. If browsers could write
--   here, anyone could give themselves a perfect record.
-- =============================================================================

begin;

create table public.games (
  id         uuid primary key,      -- chosen by the game server
  session_id uuid not null,         -- shared by the rounds of one session
  round      smallint not null,     -- 1, 2, 3...
  rounds     smallint not null,     -- how many the whole session has
  solo       boolean not null,
  started_at timestamptz not null,
  settled_at timestamptz not null,
  target     text not null,         -- what was traded: sum, max, range...
  step       double precision not null, -- one price step, as a card value
  cards      jsonb not null,        -- all five, in the order they were shown
  -- These two are in price steps, like every price in trades. Multiply by step
  -- to get card values. One step is worth 1 point of PnL per unit.
  true_value double precision not null, -- what a unit turned out to be worth
  evs        jsonb not null,        -- evs->0 is the EV with no cards showing, and so on
  unique (session_id, round)
);

create table public.game_traders (
  game_id uuid not null references public.games on delete cascade,
  trader  text not null,            -- unique within the game, e.g. player_1 or bot_mm
  user_id uuid references auth.users on delete set null, -- null: bot, guest or deleted account
  name    text not null,            -- as typed in the lobby
  is_bot  boolean not null,
  pnl     double precision not null,
  edge    double precision not null, -- value of their trades at the EV; pnl - edge is luck
  units   integer not null,          -- total size bought and sold
  primary key (game_id, trader)
);

-- For "all of my games". The primary key can't help, as it starts with game_id.
create index game_traders_user_id on public.game_traders (user_id) where user_id is not null;

create table public.trades (
  game_id        uuid not null,
  seq            integer not null,  -- order within the game
  cards_shown    smallint not null, -- which trading window, 0 to 4
  price          integer not null,  -- in price steps
  size           integer not null,
  buyer          text not null,
  seller         text not null,
  aggressor_side text not null check (aggressor_side in ('bid', 'ask')),
  traded_at      timestamptz not null,
  primary key (game_id, seq),
  foreign key (game_id, buyer)  references public.game_traders on delete cascade,
  foreign key (game_id, seller) references public.game_traders on delete cascade
);

alter table public.games        enable row level security;
alter table public.game_traders enable row level security;
alter table public.trades       enable row level security;
revoke all on public.games, public.game_traders, public.trades from anon, authenticated;

-- Save one game. A function runs as a single transaction, so a game is stored
-- completely or not at all: never a result without its trades.
--
-- "security definer" runs it with the owner's rights, so the server needs no
-- direct access to the tables. The empty search_path stops anyone substituting a
-- table of their own with the same name.
create function public.save_game(game jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.games
    (id, session_id, round, rounds, solo, started_at, settled_at, target, step, cards,
     true_value, evs)
  values (
    (game->>'id')::uuid, (game->>'sessionId')::uuid,
    (game->>'round')::smallint, (game->>'rounds')::smallint, (game->>'solo')::boolean,
    (game->>'startedAt')::timestamptz, (game->>'settledAt')::timestamptz,
    game->>'target', (game->>'step')::double precision,
    game->'cards', (game->>'trueValue')::double precision, game->'evs'
  )
  on conflict (id) do nothing;
  if not found then return; end if; -- an earlier attempt already saved it

  insert into public.game_traders (game_id, trader, user_id, name, is_bot, pnl, edge, units)
  select
    (game->>'id')::uuid, t.trader,
    -- Null if they deleted their account mid-game. Without this check, one
    -- missing account would stop the game being saved for everybody.
    (select u.id from auth.users u where u.id = t."userId"),
    t.name, t."isBot", t.pnl, t.edge, t.units
  from jsonb_to_recordset(game->'traders') as t(
    trader text, "userId" uuid, name text, "isBot" boolean,
    pnl double precision, edge double precision, units integer
  );

  insert into public.trades
    (game_id, seq, cards_shown, price, size, buyer, seller, aggressor_side, traded_at)
  select
    (game->>'id')::uuid, t.seq, t."cardsShown", t.price, t.size,
    t.buyer, t.seller, t."aggressorSide", t."tradedAt"
  from jsonb_to_recordset(game->'trades') as t(
    seq integer, "cardsShown" smallint, price integer, size integer,
    buyer text, seller text, "aggressorSide" text, "tradedAt" timestamptz
  );
end;
$$;

-- New functions can be called by anyone, so take that away first.
revoke all on function public.save_game(jsonb) from public, anon, authenticated;
grant execute on function public.save_game(jsonb) to service_role;

commit;
