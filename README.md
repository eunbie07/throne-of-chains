# Throne of Chains

[Play on Reddit](https://www.reddit.com/r/throne_of_chains_dev/comments/1yenpql/) | [App listing](https://developers.reddit.com/apps/throne-of-chains) | [Trailer](https://www.youtube.com/shorts/Dof_Q8TH2Eo)

<p>
  <img src="docs/submission/01-start-card.png" alt="Start card: the champion to beat" width="200">
  <img src="docs/submission/02-chain.png" alt="A chain clearing crests" width="200">
  <img src="docs/submission/03-incoming-boulders.png" alt="The champion's chain arriving as boulders" width="200">
  <img src="docs/submission/04-result-card.png" alt="Result card" width="200">
</p>

A daily siege duel that lives inside a Reddit post. You duel the current champion's real recorded run, and every chain they made comes at you as boulders. The subreddit's Siege Log comment thread narrates the day: dethrones, siege-count milestones and a closing recap.

If you beat the champion's score in 45 seconds, your run becomes the ghost the next person has to fight.

I built it on Devvit Web for the Reddit Game of the Day Hackathon. Day 1 was Dec 7, 2026, on my test subreddit (under 200 members). The app is uploaded there but isn't published.

## How to play

1. Open the post and tap **Siege the Throne**.
2. Tap a column to drop the next crest. No rotation, one piece at a time. You can see the next two.
3. Three or more matching crests that touch (up, down, left, right) pop. Whatever sits above falls, and if that makes a new match, it chains.
4. Pop again within 2 seconds of your last pop and you build a speed combo, up to 4 stacks.
5. A new row rises from the bottom every 7 seconds. Overflow the board and you're knocked out.
6. When the ghost makes a chain of 2 or more, boulders queue above your board with a 3-second countdown. Each step of a chain you make in that window smashes more of them: 1, then 2, then 3. Whatever is left drops on you.
7. The ghost doesn't fire for the first 8 seconds.
8. The last 10 seconds are the Last Stand: every pop scores x1.5, for you and the ghost alike.

Rules 6 and 8 belong to rules version `r3`, which starts on Dec 9, 2026 (UTC). Dec 7 and 8 stay on `r2`: no Last Stand, each popped crest smashes one boulder, and slightly different volley sizes. `src/shared/engine/rules.ts` picks the version from the day.
9. At 45 seconds the higher score wins. Ties go to the champion.

Crests differ in shape as well as color, so you can play without telling the colors apart.

## The daily part

- A scheduled job makes a new post at 00:05 UTC. Mods can also do it by hand from the subreddit menu ("Create today's post").
- Everyone gets the same seed, so the opening board and the piece sequence are identical for every player that day. Rising rows come from the same seed but adapt to your stack (a new row never makes a ready match), so they differ once boards differ.
- One twist per day, on a 5-day cycle:

  | Twist | What changes |
  |---|---|
  | Classic Siege | Nothing |
  | Sappers | A row rises every 6 s instead of 7 |
  | Three Banners | 3 crest types instead of 4 |
  | Heavy Boulders | Each volley has one extra boulder |
  | Rubble Morning | You start with 4 rows instead of 3 |

- A small optional goal each day ("Make a 4-chain", "Make two 3+ chains", and so on). It gives no reward. It's there so a loss still has something to aim at.
- 3 sieges per day. Offline practice is unlimited and records nothing.
- Every day opens with **Old Garran** on the throne. He's a bot ghost, so the first player always has someone to beat.
- Throne changes go into a log, shown with the day's top 10 on the result card.
- A stickied Siege Log comment sits on each game post. The app replies there when the throne changes hands (the first 5 changes of a day, then at most one an hour), when the day's siege count reaches 5, 10, 25, 50, 100, 250, 500 or 1000, and when the day closes (champion, top 3, siege count). The close job runs at 02:05 UTC.
- After a run, **Share to the Siege Log** posts a one-line result as a reply from your account. It only posts when you press it. The line changes with the result: took the throne, stole it by a narrow margin, fell short, held, or came back from behind (in the Last Stand, or at the 30 s mark on r2 days). The server works out the comeback from the stored timelines, not from the client. A met daily goal and a streak of 2+ days are appended.
- The result card tells you which siege of the day yours was and how far the next milestone is.
- The Hall of Kings keeps each finished day's champion permanently. The result card shows the latest 14.
- The current champion gets a crown flair, and it moves when the throne does.
- Streaks count consecutive UTC days. Your best streak is kept.
- Players who haven't joined the subreddit see a join button on the result card.

## Fairness and what the server checks

The engine in `src/shared/engine` is deterministic, so the same rules and seed give the same board on any device. Scoring uses integer math only, which keeps floating-point drift from creeping in between phones.

A ghost is stored as a short list of events (time, chain length and score after each chain) rather than a recording of taps, and every client turns that list into boulder attacks using the same rules.

When a run comes in, the server checks the rules version, timestamps and scores that only go up, minimum spacing between events, and a per-event cap on chain length and score. It also checks that the final score matches the last event and that the run isn't stale. Each run can be submitted once, and a play counts as soon as the run starts, so quitting halfway doesn't buy you a free retry.

The server doesn't replay inputs, though. These checks catch impossible timelines, and a full server-side re-simulation is still on my list.

## Tech

- **Devvit Web**: inline splash (`splash.html`) and an expanded game view (`game.html`).
- **Phaser 4** for the game. All art is drawn in code. Sound is synthesized with Web Audio.
- **Hono** routes in `src/server`: `/api/splash`, `/api/today`, `/api/run/start`, `/api/run/submit`, `/api/log`, `/api/share`, `/api/subscribe`. Internal endpoints: menu (create post, create today's post, run self-test), triggers (app install and upgrade), and scheduler (`daily-post` at 00:05 UTC, `day-close` at 02:05 UTC).
- **Redis** keys:
  - `day:{date}:throne`, `:house`, `:lb`, `:plays`, `:log`, `:total`, `:thread`, `:post`, `:closed`
  - `day:{date}:dethrone`, `:dethrone:slot` (reply throttle), `:milestones` (milestone replies, once each)
  - `run:{id}` (24 h expiry), `start:{user}:{nonce}` (start idempotency), `post:{id}:thread`, `thread:{commentId}:url`
  - `user:{name}:streak`, `user:{name}:sub`, `user:{name}:avatar`
  - `hall` (Hall of Kings, one entry per day, no expiry)
  - `flair:champion`
- **TypeScript** everywhere. `src/shared` runs on both client and server, so if you want to change the balance, `src/shared/engine/rules.ts` is the place to start.

## Development

You need Node 24+ and a Reddit developer account.

```sh
npm install
npm run login          # one-time devvit login
npm run dev            # devvit playtest on the dev subreddit
npm run build          # vite build
npm run test:types     # tsc --build
npm run test:unit      # node test runner on src/**/*.test.ts (84 tests)
npx devvit upload      # upload a new app version
```

On the dev subreddit, a moderator can run **Run self-test** from the subreddit menu. It runs 13 server checks (Redis, compare-and-set, the Siege Log comment, validation, the Hall of Kings, flair) and logs one `[SELFTEST]` line per check.

The playtest subreddit is set in `devvit.json` under `dev.subreddit`.

## Credits

Made by u/Equivalent_Paint5450. Art and sound are generated in code, and there are no third-party game assets.

Fonts: [Cinzel](https://fonts.google.com/specimen/Cinzel) and [Alegreya](https://fonts.google.com/specimen/Alegreya), bundled via `@fontsource`, SIL Open Font License 1.1.

## License

BSD-3-Clause. See `LICENSE`.
