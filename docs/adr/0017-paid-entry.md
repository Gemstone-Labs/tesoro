# 0017: Paid entry: Gemas bought with dollars, burned in public Matches, Tournaments drawn from on-chain TXP

Status: proposed (founders, 2026-12-09/10; the compliance review is still open). Supersedes ADR 0001, 0002, 0004, 0005, 0006, 0007, 0008, 0009, 0010, 0011 and 0013, and the Points cap of ADR 0012 (its Invite gate and the void-rolls-forward idea stand). ADR 0003, 0014, 0015 and 0016 stand.

## Context

To play their first Match, a Player had to Lock SOL, ETH or HYPE for months and meet Advances, Lengths, Sources, Redeem and a Pro view on the way. Launch needed three chains, a bridge, EVM vaults and a Treasury to work together. Tesoro earned only as yield landed.

## Decision

- **Solana only.** Locks, Advances, Extend, Unlock, Redeem, Instant Redeem, the Treasury, Sources, Backing, Seasons, Points, the Leaderboard Pool, the bridge, the EVM vaults and `sim_lst` go. `tesoro_core` keeps its program id, its Game-facing Match surface, Tables, Seat keys, Listing, the Invite gate and Protections. Every new account seed carries a `v2` prefix, and every Match and Tournament stores a rules version.
- **Gemas are bought.** 1 Gema = $1, paid in USDC or USDO. Tesoro keeps a Purchase Fee; the rest goes into the current Tournament's Pool. A Gema is a whole-unit balance on the Player's Account, not a token.
- **Public Match** (the Queue, Railcar): every entry is burned. The winner earns 100 TXP per Gema of their entry (entries are 1, 5 or 10 Gemas). A Railcar car hands out 50 TXP per Gema aboard, split 60/25/15 among the last three off (70/30 for two, 100 for one), each share rounded down, with the leftover going to the last off. TXP is always a whole number, recorded on chain per Account and Tournament by the settle itself.
- **Private Match** (every Challenge): the winner takes both entries as Gemas. No TXP, no fee.
- **Tournaments.** Numbered from 1 with no gaps. Each one snapshots its rules when it opens. When it ends, the program seals every TXP record end to end into one line, freezes the Pool together with the single Rollover account, and plans the prizes: a grand prize, up to ten big prizes and many small prizes, with the remainder rolling over. It then draws each prize with one bound VRF request. Prizes are numbered 0 (grand), 1 to the big-prize count, then the small prizes in order. The drawn point for prize number `i`, attempt `a` of Tournament `n` is the first 16 bytes of `sha256("tesoro-draw-v1" ‖ program id (32 bytes) ‖ n (u64 LE) ‖ randomness (32 bytes) ‖ i (u32 LE) ‖ a (u32 LE))` read as a little-endian u128, mod total TXP. A Tournament with no TXP draws nothing and rolls its whole Pool over. One Account wins at most one big prize, enforced by an on-chain skip. Big prizes need an ID check, and one person wins at most one big prize: a second one rolls over. Nobody can redraw.
- **USDO**: Tesoro's dollar token, minted only against USDC held by the program in the Reserve and burned on cash-out. Reserve USDC ≥ USDO supply. Cashing out to USDC costs a Cash-out Fee.
- No staking and no fee on Matches.

## Considered options

- **Gema as an SPL token**: rejected. A transferable Gema gets a market price. A balance on the Account keeps it something you play with, never something you sell.
- **A Purchase Fee only, with Gemas moving to the winner and TXP per win**: rejected. Two Accounts can trade wins forever and farm unlimited TXP. Burning the entries makes self-play cost exactly what honest play costs.
- **Prizes by Leaderboard rank**: rejected. A Player who plays small never wins. Instead the founders chose the "paid odds" option that ADR 0004 had rejected, because they want a $1 Player to have a real chance. Burning entries and drawing from TXP keeps it a skill-game prize draw rather than a stake on someone's own result.
- **Pool funded when Gemas are burned**: rejected by the founders, who want the Pool to grow the moment anyone buys. Consequence accepted: a Tournament's prize money and its TXP come from different Players' timing. When Players keep many bought Gemas for later, or a large Rollover arrives, each dollar played can return more than a dollar, for everyone alike and for a self-playing bot too. The pre-launch simulation sizes it. At a 15% Purchase Fee with Players playing 30% of what they buy, it is about $2.70 per dollar played.
- **TXP as events plus an oracle-recorded Merkle root**: rejected. The oracle could move an honest Player's TXP to another Account with every proof still valid. On-chain records cost rent, refunded at close, and remove the oracle from the draw.
- **Admin redraw of big prizes**: rejected. Once the randomness is public, every redraw's winner is known in advance, so a redraw is a choice.
- **USDO backed by off-chain dollars**: not now. On-chain USDC lets anyone check the backing.

## Consequences

- Fresh state: devnet is wiped and nothing migrates. Every Game's settle passes the winner's TXP record. Game IDLs and their decoded core types change.
- Tesoro earns on every purchase and cash-out, and nothing on Matches.
- The draw is checkable by anyone from chain data. `crates/tournament_rules` and `app/src/lib/tournament/rules.ts` hold the prize plan, drawn point and Railcar shares, and agree byte for byte with shared vectors.
