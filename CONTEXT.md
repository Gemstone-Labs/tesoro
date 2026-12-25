# Tesoro

Stakers play now with yield they have not earned yet: Tesoro advances a Lock's projected yield as Gemas to play with, and the Lock stays locked until they are paid back.

Player words and code words: on 2026-10-19 the founder renamed the money terms Players read to plain words (Lock, Locked amount, Length, Earned, Left to pay back, test SOL). Code, programs, IDLs and the developer docs keep the older names (Position, Principal, Horizon, Accrued Yield, Debt, simSOL); each entry below names both. ADRs keep the words of their day.

## Language

### Paid entry (ADR 0017, proposed 2026-12-10)

These terms replace the yield economy when ADR 0017 ships. Until then the sections below still describe the running code.

**Gema** (paid entry):
The play unit, bought with dollars: 1 Gema = $1, paid in USDC or USDO. It is a whole-number balance on the Player's Account (10^6 base units per Gema), not a token: it cannot be sent, sold or cashed out. A Public Match burns it; a Private Match moves it to the winner.
_Avoid_: credit, token, coin, chip, ticket

**TXP** (Tesoro XP):
What a public Match win earns: 100 TXP per Gema of the winner's entry (a $1 / $5 / $10 win earns 100 / 500 / 1,000 TXP). A Railcar car hands out 50 TXP per Gema aboard to its last three off. Always a whole number. TXP counts only in the Tournament where it was earned, and each TXP is one chance at every prize drawn.
_Avoid_: tickets, entries, points, XP alone

**Tournament**:
One numbered prize period. Purchases fill its Pool and public wins add TXP. When it ends, Sealing and the draw pay its prizes. Each Tournament's rules (prize shares, small-prize size, windows) are fixed when it opens.
_Avoid_: Season, round, lottery

**Pool**:
The USDO a Tournament's prizes are paid from. It grows with every purchase (the amount after the Purchase Fee) and takes in the Rollover at the draw, up to the Payout cap.
_Avoid_: Leaderboard Pool (retired), Pot (one Match's entries), jackpot

**Rollover**:
The one account that collects money no current prize took: whatever is over the Payout cap, rounding remainders, unclaimed or voided prizes, a second big prize drawn to the same Account or won by the same person, a Tournament with no TXP. Draws take from it in Tournament order, each up to its Payout cap.
_Avoid_: carry-over Pool, next Pool

**Payout cap**:
The most one Tournament pays out: a fixed amount per TXP, fixed when the Tournament opens (proposed 0.019 USDO per TXP, which is 95 cents per Gema played). Money over it stays in the Rollover for later Tournaments, so a week where people buy far more than they play doesn't pay out more than was played. Screens show "Prizes this Tournament" (what the plan pays) next to the whole Pool.
_Avoid_: limit, ceiling

**Grand prize, big prizes, small prizes**:
A Tournament's prizes: one grand prize, up to ten big prizes and as many small prizes (25 USDO each to start) as half the Pool allows, up to a set number (at most 4,096); past that number each small prize grows, so half the Pool is still paid out. Big prizes need an ID check. One Account and one person win at most one big prize; a big prize drawn to an Account that already holds one rolls over, with no redraw. Small prizes are paid straight to the winner's wallet, with no limit per Player.
_Avoid_: jackpot, reward

**Sealing**:
Laying every TXP record of an ended Tournament end to end, as one line from 0 to the total TXP, so that each Account owns one stretch. It runs in batches that anyone can send.
_Avoid_: snapshot, Merkle root

**Drawn point**:
Where one prize lands on the sealed line: `sha256("tesoro-draw-v1" ‖ program id ‖ Tournament (u64 LE) ‖ randomness ‖ prize number (u32 LE) ‖ attempt (u32 LE))`, first 16 bytes as a little-endian u128, mod total TXP. Prize numbers run grand 0, big 1 to 10, then the small prizes. The record whose stretch holds it wins. Anyone can recompute it from chain data. The randomness is MagicBlock VRF's 32 bytes, or, when the draw fell back to the backup (ORAO VRF, after an hour of MagicBlock windows), `sha256` of ORAO's 64 bytes.
_Avoid_: ticket number, winning number

**Tournament reveal**:
A replay of one Tournament's recorded draw, opened with "Watch the draw": the grand prize, then the big prizes with their winners' names (a short wallet address when there is none), then the small prizes as a count and size. It plays only after the browser's own check of the draw passes, shows the same winners to everyone at any time, and never claims or pays a prize.
_Avoid_: live draw, draw show, lottery draw

**USDO**:
Tesoro's dollar token, minted only against USDC the program holds in the Reserve and burned on cash-out. Prizes are paid in USDO. A Player can spend it on Gemas or cash it out to USDC.
_Avoid_: stablecoin (in Player copy), credit, dollars (alone)

**Cash**:
What the app calls the USDO in a Player's wallet: dollars from prizes, for Gemas or to cash out as USDC. The Wallet, its sheets and Help say Cash; the docs, the Terms and the wallet's own signing screen name USDO.
_Avoid_: balance (alone), winnings

**Reserve**:
The program's USDC account backing USDO. It always holds at least as much USDC as there is USDO.
_Avoid_: Treasury (retired), vault

**Public Match**:
A Match in the Queue or Railcar. Every entry is burned and the winner earns TXP.
_Avoid_: ranked, paid Match

**Private Match**:
A Match against one chosen opponent: every paid Challenge, including a Friend's. The winner takes both entries as Gemas. No TXP and no fee.
_Avoid_: wager, side bet, friendly

**Purchase Fee**:
Tesoro's share of every Gema purchase (proposed 15%), shown before the Player signs. The rest goes into the current Pool.
_Avoid_: rake, Platform Fee (retired)

**Cash out**:
Turning USDO into USDC (at least 1 USDO), less the **Cash-out Fee** (Tesoro's share, proposed 5%).
_Avoid_: Redeem, withdraw (in Player copy)

**Retired by ADR 0017** (when it ships): Lock, Deposit, Pack, Locked amount, Advance, Extend, Extend Limit, Length, Unlock Estimate, Earned, Staking Rate, Source, Left to pay back, Pro view, Redeem, Redeem now, Payout order, Entry draw, Instant Redeem, Treasury, Yield Report, Yield Fee, Platform Fee, Studio Fee, Leaderboard Fee, Delivery Fee, Leaderboard Pool, Season, Points, Backing, Request, Offer, Backer, and Railcar's Prize (a car now hands out TXP).

### Money

**Lock** (code and on-chain: Position):
A staker's locked, yield-bearing stake in Tesoro. What it holds (its Locked amount) is never played with and never pays anything back; only its yield does. Players see "SOL Lock 1", "Your SOL Locks", "New Lock"; the action that makes one is "Get Gemas".
_Avoid_: Position (in Player copy), stake, collateral. "Deposit" and "Vault" are the Simple view's words for it, below.

**Deposit** (Simple view; code: a SOL Lock with a 12-month Length and its Advance taken):
What a beginner puts in through a Pack. The Simple view never says Lock, Advance, Length, staking or APY (`app/src/plain-words.test.ts` guards `vault/` and `components/deposit/`). Players read "You get your deposit back after about 12 months": about, never a promise, and what comes back depends on the SOL price when they withdraw.
_Avoid_: buy, spend, purchase (a deposit is money that comes back)

**Pack**:
One of the three fixed deposits in the Simple view's Buy Gemas modal: Starter $100, Player $250, Pro $500. Code names it `DepositPack`; the waitlist's reveal pack is a different thing.

**Vault** (Simple view's money page, `/vault`):
Your Gemas, your deposits and when each comes back, and your winnings to cash out. **Pro view** (code: the Advanced view) is today's Wallet. Its switch sits on the Vault under the balance card and in both Buy Gemas modals (switching in a modal swaps to the other one). Every Account starts with Pro view off and remembers its choice. Buy Gemas is the Vault's main action; Borrow Gemas beside it opens Post a Request on the Backing board.

**Locked amount** (code and on-chain: Principal):
The staked amount inside a Lock, as opposed to the yield it earns. It is only ever locked, never spent. In sentences Players read "your SOL" or "what you lock".
It is not guaranteed: if the staking token's rate falls after the Lock's yield was paid out, Unlock returns what is left of the Player's tokens, which can be worth less than the Locked amount (founder, 2026-10-28; the Treasury does not cover it). The Unlock screen shows the amount short before Unlock and on the receipt, read from the program's own `UnlockShortfall` event.
_Avoid_: Principal (in Player copy), deposit, capital, collateral

**Advance**:
Gemas issued upfront against the projected yield of a Lock over a chosen Length, creating an obligation that keeps the Lock locked until it is paid back.
_Avoid_: loan, credit line, borrow, PNPL credit

**Extend**:
Adding months to a Lock's open Advance while some is still left to pay back, up to a total Length of 12 months. The added months' Gemas arrive at once as the owner's own Gemas of the same Source, at that Source's original price, and the Unlock Estimate moves out by the added months. Once it is paid back the Player takes another Advance instead.
_Avoid_: top-up, second Advance, refinance

**Extend Limit**:
A Player's own cap on the months Extend may add in any 30-day period, across all their Locks: 3 until they set it, 0 (Extend off) to 11 when they do. A Player can Extend at most once every 24 hours. Lowering the limit applies at once; raising it applies 24 hours later. Counted on real time, not the simulated yield clock.
_Avoid_: borrowing cap, credit limit

**Length** (code and on-chain: Horizon):
The period (1–12 months) a staker chooses when taking an Advance; the Advance is the Lock's whole projected yield over it (Gemas are 100% of the yield), so the Unlock Estimate lands at the end of the Length. The Yield Fee is taken later, when the Gemas are cashed out. A Lock holds at most one open Advance. An open Advance with some left to pay back can be extended up to a total of 12 months (see **Extend**).
_Avoid_: Horizon (in Player copy), term, lock period, maturity

**Unlock Estimate**:
The projected date a Lock is paid back and unlocks. An estimate, never a promise: it moves with the provider's actual yield.
_Avoid_: unlock date, maturity date

**Earned** (code: Accrued Yield):
The yield a Lock has earned since it opened: its Locked amount times its staking growth since then (nothing is taken from it as it accrues). Always current; nobody has to record it, and it is what pays back the Advance and lets Gemas be Redeemed.
_Avoid_: Accrued Yield (in Player copy), refreshed yield, reported yield, cranked yield

**Staking Rate**:
How much of its asset one unit of a Lock's staking token is worth. It grows as the staking provider earns; its growth since a Lock opened is that Lock's yield. On devnet it is simulated (a fixed test APY, 1 month = 10 min). Not shown to Players.
_Avoid_: exchange rate, redemption rate, price, APY

**Gema** (plural Gemas):
The single play unit shared by every chain, worth $0.01 at the moment it is issued. Every Gema is a redeemable claim on its Source.
_Avoid_: credit, ORO, points, tokens, coins, chips, balance

**Source**:
The Advance a Gema was issued from, which fixes the asset and the amount that Gema redeems for. Gemas are equal at the table but not at redemption: its value follows its Source asset.
_Avoid_: backing (reserved for backing a player), provenance, collateral

**Left to pay back** (code and on-chain: Debt):
The outstanding Gemas Sourced from a Lock, fixed in the Lock's own asset ("0.55 SOL left to pay back"). Only the Lock's own Earned yield, or the return of Gemas Sourced from it, ever reduces it; the Lock stays locked until it reaches zero ("Paid back").
_Avoid_: Debt (in Player copy), loan balance, obligation

### Identity

**Account**:
One person's single Tesoro identity, holding one address per chain family (Solana, EVM). Locks, Gemas, Match history and Backings all belong to the Account, never to a wallet.
_Avoid_: wallet, user

**Profile**:
The display name and picture a Player chose for their Account, kept on chain and public. It decorates the Account; it holds nothing and is not the Account. Names are labels, not identities: they are not unique.
_Avoid_: account (the Profile is only how the Account is shown), username, handle

**Invite**:
A one-time code emailed to one waitlist member that allows exactly one Account to be created on mainnet, used up when that Account is created. Every mainnet Account needs one until the public launch; members cannot pass on extra Invites.
_Avoid_: referral, access code, whitelist spot

**Name service name**:
A `.sol` (Solana Name Service) or `.eth` (ENS) primary name of a wallet the Player attached to their Profile. It is shown with a verified mark because the registry says the wallet owns it and the wallet proved it belongs to the Account.

**Friend**:
Another Account that both Players agreed to keep in each other's private list, kept off chain and seen only by the two of them. Friendship is a convenience: it changes no rule of play, Points or payouts.
_Avoid_: follower, contact, buddy, invite

**Friend request**:
One Player's ask to become Friends with another Account, which becomes a friendship only when the other Player accepts it.
_Avoid_: invite (an Invite is the waitlist's way into mainnet)

**Friend link**:
A Player's own shareable link that makes whoever opens it and accepts their Friend, with no further step from the owner. The owner can reset it, which ends the old link. Keep the capital F mid-sentence ("your Friend link").
_Avoid_: add-me link, invite link, referral link

### Play

**Game**:
A title in Tesoro's catalogue, made by a Studio. The catalogue is four Games: Buckshot Hold'em (heads-up poker, real-time), Block Burst (a live block-placement puzzle, two Players on the same pieces for 90 seconds), Trading Duel (real-time, two Players pick boxes on a price grid and score when the live price line passes through them, over two and a half minutes) and Vanguard (real-time blitz Stratego: hidden ranks, 10 seconds a move, every rank has a power, capture the enemy Supply Truck).
_Avoid_: app, title, Match (a single contest)

**Seed**:
The shared pieces both Players of a Block Burst Match or Free Challenge play, so their scores are directly comparable: at the same time in a Match, each on their own clock in a Free Challenge. A score counts only as the server's replay of the Player's inputs against the Seed.
_Avoid_: level, round, puzzle
In UI copy the Seed is never named: Players see "the same pieces" (Block Burst).

**Match**:
A contest between two or more Players with equal entries (100, 500 or 1,000 Gemas, on mainnet and in test mode), settled once. In a head-to-head Match the winner takes the Pot minus Fees; in a Railcar Match the last three Players off share it; a draw or an abandoned Match refunds both entries; a no-show (both Players checked in, then neither acted) settles as a draw minus each side's Platform Fee. No Match can start settling more than 7 days after it opened: after that, only a refund is possible, in any Game.
_Avoid_: game (the catalogue title), bet, wager, contest

**Pot**:
The Gemas entered into one Match, held in escrow until settlement. Winners receive the actual Gemas of the Players who lost them, each keeping its Source. The program, never the app, chooses which Gemas an entry uses: the entrant's own-Sourced Gemas first, then won Gemas whose planned repayment date is earliest (see **Entry draw**).
_Avoid_: prize pool, jackpot (the Leaderboard Pool is a different thing)

**Entry**:
The Gemas a Player puts into one Match: the same amount for every Player in it, from the entry sizes on offer.
_Avoid_: bond, stake, buy-in, bet

**Queue**:
The waiting line for one game at one entry size, where Players are paired with the next entrant. An entry that is not paired waits 1 hour before it can be refunded. The opener of a Block Burst Queue Match tells the Queue their page is there (a presence lease); a Match whose opener has been gone for 30 seconds is skipped by the Queue and the Play now count (Challenges ignore it). In every head-to-head game, Challenges included, a joined Match gets no Table while its opener's page has been gone for 30 seconds; without a Table within 5 minutes both entries are refunded.
_Avoid_: lobby, matchmaking pool

**Quick play**:
One Queue entry across the head-to-head Games in the Player's Quick play setting (one or more of Block Burst, Hold'em, Trading Duel and Vanguard; Railcar stays separate), at one entry size. The Play page shows one Quick play button above the Game tiles with the entry picker beside it: the Player picks the entry on each tap (the smallest by default). The setting holds only the Games; it is set on the Player's own Account page and follows them across devices (stored off chain per Account). With no setting, or signed out, it uses all four Games. When the setting cannot be read, Quick play offers Try again and does not enter. It joins an open public Match in any of those Games; if none is open, it opens one in the Game with the most Players waiting and waits there like any Queue entry. A Player is entered once: a Match they already have in any head-to-head Game is continued instead. Trading Duel is searched for SOL only.
_Avoid_: matchmaking, auto-match, any game

**Challenge**:
A game one Player opens for one chosen opponent, outside the Queue. A paid Challenge is a Private Match, sent through a link (and to a Friend's Friends page); a Free Challenge goes to a Friend only and is not a Match. A Player opens at most 10 Challenges a day, paid and free together.
_Avoid_: invite, private table, duel

**Free Challenge**:
A Block Burst game one Player sends to one Friend with no entry: no Gemas, no TXP, no prize chances, nothing on chain, so it works with 0 Gemas. Only that Friend can accept, within 24 hours; the opener can cancel until then. A Player opens at most 10 Challenges a day, free and paid together. Each Player's 90-second run starts when that Player taps Play, any time within a day of acceptance; both runs share one Seed, hidden from each Player until their own run starts. The Friends service replays each Player's moves to score them; both read the same result once both have played, and a Player who never plays by then makes it Not played, with no winner. It is not a Match: it never appears in history, a Tournament, the Leaderboard or a Player's record.
_Avoid_: free Match, free invite, friendly, practice Match

**Keeper**:
The off-chain service that does only what no Player transaction can carry: the Tournament run, the safety sweep, the janitor, the Hold'em reveal and the Table-pool repair, each started by a timer and exiting when done. It pays fees and rent, holds no Player funds and is permissionless on chain. Anything a Player's next transaction can do (join with a Table assigned, finalize, settle chunks, close) is done there instead. See ADR 0016.
_Avoid_: bot, cranker, relayer (the relayer is the fee payer of free Player transactions)

**Table**:
A seat for a Match that Block Burst, Hold'em, Trading Duel and Vanguard keep ready on MagicBlock between Matches. A Match is bound to exactly one Table, which shows nothing from the Match before. Players never set a Table up or pay for one; Tesoro does, once per Table, and each Game has a capped number of them.
_Avoid_: room, lobby, server

**Seat key**:
A key made on the Player's device for one Match. The Player's wallet signs the entry once and names the Seat key, which then signs everything else in that Match: check-in, moves, the rollup login and the finish requests. It can act only for that Player's seat in that Match. Beyond staging and placing the entry the wallet approved for that Match (a large entry's Ticket names the Match it is for), it never moves Gemas out of the Account. Players never see it.
_Avoid_: session key, burner wallet, device wallet

**Chips**:
In-match score units in Hold'em with no value outside the Match: the stack a Player bets with at the table. (Trading Duel scores points, which work the same way.) Gemas enter a Match once and leaves once; Chips are only the scorekeeping in between.
_Avoid_: in-game Gemas, bets

**Platform Fee**:
Tesoro's fixed share of every Pot on every game, taken in Gemas at settlement. One of Tesoro's three revenues, with the Yield Fee and the Instant Redeem Fee. Nothing is ever charged on a Locked amount.
_Avoid_: rake, commission, house edge

**Yield Fee**:
20% of yield when it is cashed out (SOL, ETH and HYPE alike): on a Redeem, on the repaid part of an Instant Redeem, when the Treasury redeems the Gemas it bought, and on a Lock owner's free yield at Unlock (including what a Return gave back). Taken once per cash-out, from what leaves: 1,000 Gemas Redeem for $8.00. Never charged on a Locked amount, on fee Gemas (Platform, Studio, Leaderboard Fees) or on prize Gemas. Half is Tesoro's revenue and half is owed to the Leaderboard Pool, both counted when the cash-out happens. Each Advance keeps the Yield Fee and the Pool's share in force when it was taken.
_Avoid_: performance fee, staking commission, interest

**Delivery Fee**:
A flat amount, in the asset the Player receives (ETH or HYPE), that the vault keeps when an Unlock or a Redeem is sent to an EVM chain. It pays for the cross-chain send, which Tesoro's sponsor makes in SOL inside the Player's own transaction, so the Player never needs SOL. Shown before signing as "You get X, Delivery Fee Y". Fixed when the Redeem is made, never more than a tenth of what the Player receives, and a Redeem below a minimum is refused. Not charged on SOL, and not a revenue: it covers the send.
_Avoid_: gas fee, bridge fee, network fee

**Studio Fee**:
The additional share of the Pot a game's studio sets for itself on top of the Platform Fee, taken in Gemas at settlement. At most 10% of the Pot.
_Avoid_: developer cut, revenue share

**Leaderboard Fee**:
A fixed share of every Pot on every game (1% at launch), taken in Gemas at settlement on top of the Platform Fee and the Studio Fee, and paid into the Leaderboard Pool. A draw or a refund pays none. It is Tesoro's way of funding the prizes, not revenue. Its Gemas are repaid third in the **Payout order**.
_Avoid_: tournament fee, jackpot contribution, rake

**Leaderboard Pool**:
The prize money of the Leaderboard: the Gemas collected from Leaderboard Fees plus half the Yield Fee, held by a Tesoro Account that no person controls and paid out to the top Players of each Season. Gemas from Leaderboard Fees keep their Source. The Yield Fee half arrives as **prize Gemas**, each backed by staking tokens set aside for them, so prizes can be Redeemed at once. Every rank is paid the same mix of coins (SOL, ETH, HYPE) from a budget frozen when the Season is recorded. Not a Pot: a Pot belongs to one Match.
_Avoid_: prize fund, jackpot, treasury (a Treasury is Tesoro's own holdings)

**Season**:
One week of the Leaderboard, Monday 00:00 UTC to the next Monday, numbered from 1 (Season 1 starts on 2026-10-05). The Leaderboard Pool is paid out 48 hours after the Season is recorded (shortly after it ends), once Tesoro has had the chance to void Players found cheating; a voided Player's slot pays nothing, the other ranks keep their places, and the voided share, and anything else not paid, rolls into the next.
_Avoid_: round, epoch, tournament

**Points**:
What a won Match earns its Player in a Season: one point for every 100 Gemas of entry, the same in every game. Losses, draws and refunds earn none. A backed Match earns them for the Player who played, not for the Backer. Only a Player's first 3 wins against the same opponent in a Season earn Points; later wins still pay the Pot. In Railcar only the last Player off wins Points, and the second-last Player off counts as the opponent. Ties in a Season go to the Player who first won in it.
_Avoid_: score (a game's own result), XP, rank

**Studio**:
The maker of a game. Anyone who controls a game's program can register it, so the game can use Gemas. Tesoro's own games have Tesoro as their Studio. A Studio is **listed** when Tesoro has accepted its game (see **Listing**) and **unlisted** otherwise.
_Avoid_: developer, partner, publisher

**Listing** (a **Listed Game** is one whose listing is in force):
Tesoro's acceptance of a Game: free to apply, $500 a year once accepted, tied to the exact build Tesoro approved. Only a Listed Game earns Points, gets sponsored SOL costs, has its Studio Fee repaid ahead of other holders (second in the **Payout order**) and can be Backed. Unlisted Games still work, but do none of those. An upgrade of the Game to different code ends its listing until Tesoro approves the new build; a Match opened before the upgrade can then only be refunded.
_Avoid_: whitelist, verification, certification

### Railcar

**Railcar**:
A Game in which 5 to 100 Players, each with an entry of 100 Gemas, ride one car with a Bomb hidden inside it and choose when to Jump. Railcar has one Queue. The last three Players off before Impact each get their entry back, then share the rest of the Prize 60/25/15 (two Players off: 70/30; one: all of it). Everyone else gets nothing: a Player who Jumps earlier loses their entry, the same as a Player still aboard at Impact. If nobody Jumps, every entry is refunded with no Fees. Screens may call a Railcar Match a "ride".
_Avoid_: round, crash game, bet, cash out

**Boarding**:
How Players enter a Railcar Match. The car waits for its 5th Player, then counts down 30 seconds in which anyone may board, up to 100, and leaves. Until it leaves a Player may step off for a full refund. The departure time is fixed the first time 5 are aboard and never restarts: if stepping off leaves fewer than 5 at that time, the car waits and leaves the moment a 5th boards.
_Avoid_: lobby, queue (the Queue is one Game's waiting line at one entry size)

**Bomb**:
The hidden charge inside a Railcar car. It is never shown on any screen; only its warnings, the Tells, show on the car. It goes off at the Crash point, and the explosion is the Impact. Everything about it is drawn at random when the car leaves and published after the Match.
_Avoid_: wall (round 1's theme), crash, fuse

**Crash point**:
The point on the track where the Bomb goes off, drawn at random when the car leaves and hidden from everyone until Impact. Its odds are published: no Bomb in the first 5 seconds, then a chance that rises steadily with every second (the chance it goes off in the next second is 1.9 in 100 at 10 seconds, 6.9 at 25, 13.1 at 45); half of all rides are over by 25 seconds, about 9 in 10 by 41, about 1 in 190 passes a minute and none passes 2 minutes before any Brake. Anyone can check it after the Match.
_Avoid_: multiplier, bust point, timer

**Prize**:
What the last three Players off share in a Railcar Match: the Pot minus Fees, fixed when the car leaves (5 Players at 100 → 470) and shown on the car during the ride. Each Player who Jumps drops their entry onto the pile; the Players still aboard at Impact leave theirs there too. If nobody Jumps there is no Prize: every entry goes back and no Fees are taken. Not the Leaderboard's prizes, which come from the Leaderboard Pool.
_Avoid_: pot (the Pot is every entry, before Fees), jackpot, prize pool

**Tell**:
A warning the car gives as the Bomb nears: screws pop, a bolt and a panel rattle, sparks fly with a creak. They show on the car itself (a glow under it and at the door seams, then the whole car outlined in hot light), never as the Bomb. The screws show on every ride; the bolt and panel show on 3 rides in 4 and the sparks on 2 rides in 3, each on its own. A Tell that shows starts a random distance before the Crash point within its published range: screws 9–18 seconds, bolt and panel 5–9, sparks 3–5 at full speed. A Tell that does not show is never announced, so after any Tell the Bomb can go off with no further warning. A few false screws come in the first 1–9 seconds of a ride and look exactly like the real ones. On a short ride whose screws would start before departure, the screws start when the car leaves. Tells hint, never pin the Crash point.
_Avoid_: signal, hint, clue, warning (on screens only; the term is Tell)

**Brake**:
A Player's one action per Railcar Match besides Jumping, usable only while aboard: it halves the car's speed for 5 seconds. The car slows for everyone, but only the Player who Braked sees it: every other screen shows the car as before, so a Brake is a safety margin nobody else knows about. Each Player sees only their own Brake; all Brakes are revealed with the Crash point after the Match. A Brake pressed during another adds 5 more seconds at half speed; the car never goes slower than half speed. The Crash point and the Tells stay where they are on the track, so braking changes when they arrive, not where.
_Avoid_: power-up, boost

**Jump**:
Leaving the car during a Railcar Match. Jumps are ordered as the game receives them; a Jump that arrives after Impact does not count, and the Player is still aboard. Only the last three Jumps before Impact are paid; an earlier Jump gets nothing back, and its entry stays on the pile. A Player whose connection drops stays aboard; there is no automatic Jump.
_Avoid_: cash out, exit, bail, early-jump refund (removed 2026-11-15; no Jump is refunded)

**Impact**:
The moment the car reaches the Crash point and the Bomb goes off. It ends the Match; everyone still aboard loses their entry. Screens show it as the explosion.
_Avoid_: crash (round 1's theme, not the event), bust, explosion (on screens only; the term is Impact)

### Vanguard

**Supply Truck**:
Each Army's objective piece in Vanguard. Capturing the enemy Supply Truck wins the Match. It moves one square, three times in all, never in two of its own turns in a row, and is shown to the enemy after its third drive. Rescue can send it across the board.
_Avoid_: flag, king

**Landmine**:
A Vanguard piece that never moves and beats every attacker, whatever its rank, and stays. Nothing clears it: the Engineer used to (before rules version 6) and no longer does. A Major that digs in becomes one.
_Avoid_: bomb, mine (in UI copy), defuse

**Depot**:
The square in each Army's base that the enemy raids. A one-square step onto it claims it once per Match and banks a Two-Step Turn. Jumps, wadi crossings, Recon runs, Rescues and the Dust Storm never claim one.
_Avoid_: base, flag square

**Two-Step Turn**:
A turn of two steps instead of one, banked by raiding the enemy Depot and spent before moving. Each step is one square for every piece; no Jump, wadi crossing, run or power except Become a Spy.
_Avoid_: double move, extra turn

**Dust Storm**:
Once per Match, on a turn between the 10th and the 18th, a random row or column with at least two pieces drifts one square. It is blind to rank and never claims a Depot.
_Avoid_: sandstorm, shuffle

**Power**:
What a Vanguard rank can do beyond moving one square and attacking. Every rank has one: Spy beats the 10, whichever of the two attacks; Recon runs any distance in a line; Engineer Blasts; Sergeant slides on diagonals; Lieutenant Jumps; Captain steps in 8 directions; Major Digs in; Colonel Rescues; General crosses a wadi; General of the Army Becomes a Spy.
_Avoid_: ability, skill, special

**Blast**:
The Engineer's power. It blows itself up (it leaves the board and is shown) and every piece on the squares around it, the enemy's and its own, turns face up for good. Nothing else is hurt. Uses the turn.
_Avoid_: explosion, defuse

**Jump**:
The Lieutenant's power. Besides its step, it may jump one neighbouring piece, either Army's, straight up, down, left or right onto the empty or enemy-held square right behind it. It can't jump a wadi. (The General's wadi crossing is a different power: it crosses a wadi, not a piece.)
_Avoid_: leap, hop

**Dig in**:
The Major's power. It turns the Major into a Landmine for good; it never moves again. Sealed: the opponent can't tell which piece dug in, and a face-down Dig in is a Pass in public. Counts as a missed turn.
_Avoid_: fortify, bury

**Rescue**:
The Colonel's power. The Colonel blows itself up (it leaves the board and is shown) and its Army's Supply Truck jumps from anywhere onto its square. Everyone sees where the Truck went. Costs no fuel and uses the turn.
_Avoid_: teleport, recall

**Become a Spy**:
The General of the Army's power. It turns into a Spy for good, so it can beat the enemy 10 without trading pieces. Free: it doesn't use the turn, and the Player makes their action in the same turn. Sealed, like Dig in; a switch never has an event of its own unless the piece was already face up.
_Avoid_: disguise, downgrade

**Pass**:
Giving up a Vanguard turn on purpose. A Pass counts as a missed turn: three in a row, Passes and timeouts mixed, lose the Match. It is not a move toward the 200-move cap and is refused inside a Two-Step Turn.
_Avoid_: skip, forfeit

### Backing

**Backing**:
An agreement, accepted by both sides, in which a Backer funds a Player's full entry into one Match. On a win the Backer's entry is returned first and the remainder is split by the share the Backer offered. A Backer loses the entry when their Player loses, in Railcar whether the Player Jumped early or was aboard at Impact. It cannot be revoked once the Match starts.
_Avoid_: staking (a player), sponsorship, scholarship, loan

**Request**:
A Player's public listing asking to be backed for a game and entry size, shown with their real Match history. It carries no split; Backers answer it with Offers and the Player accepts one.
_Avoid_: application, ask, listing

**Offer**:
A Backer's terms for a Backing, made on one Request: game, entry and the Player's share of the surplus. The Backer chooses whom they back and the Player accepts or declines. There are no public Offers. An Offer holds back an amount of the Backer's Gemas, not particular Gemas; the Gemas are drawn by the **Entry draw** when the backed Match opens. Only Listed Games can be Backed.
_Avoid_: bid, proposal, deal

**Backer**:
The holder of the Gemas that fund a Backing. Only they bear the loss; their own Lock pays back as usual.
_Avoid_: investor, sponsor, staker (as a role in a Backing)

**Player**:
Whoever plays a Match, whether with their own Gemas or under a Backing. A backed Player never owes anything and can never redeem or redirect the Backer's Gemas.
_Avoid_: user, gamer, backee

### Redemption

**Redeem**:
To turn Gemas into their Source asset, possible only as far as the Source Lock's yield has actually been Earned and has reached those Gemas by the **Payout order**. Winning Gemas never shortens the winner's own lock. The Player chooses how many to Redeem and is paid their value less the Yield Fee; Gemas whose yield has not landed can instead be Instant Redeemed. What a Player can Redeem never goes down unless they Redeem or spend it: another holder's Redeem, the Lock owner's Extend, a new fee or an Instant Redeem cannot lower it.
_Avoid_: withdraw, cash out, claim

**Redeem now** (an amount, not an action):
What a Player's Gemas on one chain can be Redeemed for at full value at this moment. The Wallet shows it per chain, with an estimated "ready by" date for the rest.
_Avoid_: available balance

**Payout order**:
The order in which yield that lands on a Source repays that Source's Gemas. Only yield that lands after a Gema exists counts for it.
1. the Platform Fee Gemas;
2. the Studio Fee Gemas of Listed Games;
3. the Leaderboard Fee Gemas;
4. all other Gemas of the Source, in proportion to what is still unpaid;
5. Gemas added by each Extend, one tranche at a time, after everything issued before them, so an Extend never slows an earlier holder.

A Gema keeps its place for life: moving, betting or winning it changes neither its class nor its tranche. The order only changes who is paid first; the Lock's Left to pay back and Unlock Estimate do not change. One Match's fees turn into SOL in weeks instead of up to 12 months.
_Avoid_: priority queue, waterfall, seniority

**Entry draw**:
The program's rule for which Gemas an entry uses: the entrant's own-Sourced Gemas first, then won Gemas in order of planned repayment date, earliest first (the date the Gemas' Lock is projected to finish paying them back). Nobody can choose a different order. The Gemas an opponent wins from you are therefore your fastest ones.
_Avoid_: coin selection, lot picking

**Entry Ticket**:
A half-built entry. When an entry needs more Gemas lines than one transaction fits, the app stages the lines into an Entry Ticket over several transactions and then opens or joins the Match with it. While a Ticket is open the Player's other entries wait; the Player can cancel it, and it expires back to the Player's Gemas untouched. A Player whose free Gemas cover an entry can always enter.
_Avoid_: batch, partial entry

**Instant Redeem**:
Selling Gemas (won or own) to Tesoro's Treasury for their Source asset before the Source's yield has landed. The Yield Fee comes off first, then 25% (the **Instant Redeem Fee**): 1,000 Gemas pay $6.00 now instead of $8.00 later. Of the Instant Redeem Fee, one fifth is owed to the Leaderboard Pool and four fifths are Tesoro's, counted when the Treasury redeems the Gemas it bought. It is an order: the Player requests it, the Gemas wait in the order and cannot be played, and Tesoro fills it, in full or in part, while the Treasury of that asset can pay. The Player may cancel an unfilled order at any time, and an order that nobody fills expires and returns the Gemas. Only free Gemas whose yield has not landed yet are sold; landed Gemas are simply Redeemed (less the Yield Fee), never sold. A Player may sell their own deposit's Gemas too, and chooses how many. What the Source Lock has left to pay back, and its counts, are untouched.
_Avoid_: early withdrawal, cash out, sell (as the action name)

**Treasury**:
Tesoro's own holdings and revenue, one per asset (on Solana, and inside each EVM vault). It collects Tesoro's half of the Yield Fee, fills Instant Redeem orders while it holds enough, is refilled when the Gemas it bought are redeemed (paying the Yield Fee like anyone), and Tesoro may withdraw from it at any time. It is held in the staking token's shares and spends only fees already realised (at cash-out), never what Gema holders of an unlocked Lock are still owed and never the Pool's part. It also tops up a staking-token Lock's Unlock when the custody falls short of the owner's Locked amount, but only by the growth, since their yield was priced, of the tokens set aside for that Lock's yield, net of any fall since; it never makes up a fall of the staking token. Holders carry a slash of the staking token as if they held it themselves; the Treasury does not insure them. Not the Leaderboard Pool, and not a Lock.
_Avoid_: reserve, vault (a Lock's custody), pool

**Yield Report**:
An ETH or HYPE vault's statement of a Lock's Earned yield (and what the vault's Treasury still holds), carried to Solana when a Player's Redeem or Unlock needs it. Anyone may ask for it; nobody can alter it.
_Avoid_: sync, refresh, crank

### Protections

**Entry Limit**:
A Player's own cap on the Gemas they may enter into Matches in any 7 days. Off until they set it; lowering applies at once, raising applies 24 hours later.
_Avoid_: loss limit, betting limit, wager cap

**Break**:
A period of 1 day to 6 weeks, chosen by the Player, in which they cannot enter Matches. It cannot be ended early. Redeem and Unlock keep working.
_Avoid_: cool-off, pause, timeout

**Self-Exclusion**:
A period of 6 months or more, chosen by the Player, in which they cannot enter Matches, take Advances or Extend. It cannot be ended early. Redeem and Unlock keep working.
_Avoid_: ban, account closure, lockout
