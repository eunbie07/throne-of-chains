# Throne of Chains: Devpost text

**Tagline for the page:** A daily siege duel on Reddit: the champion's chains become your boulders. Beat them in 45 seconds and you become the champion.

Sections under "Page text" are meant to be pasted into Devpost.

## Links

- App listing: https://developers.reddit.com/apps/throne-of-chains
- Demo post: https://www.reddit.com/r/throne_of_chains_dev/comments/1yenpql/
- Video (under 1 minute): add the YouTube link if a video is uploaded, otherwise leave this field empty
- Code repository (optional): https://github.com/eunbie07/throne-of-chains

---

## Page text

### What it does

Throne of Chains is a daily puzzle duel inside a Reddit post where you fight the current champion's real recorded run: every chain they made comes flying at your wall as boulders. The subreddit's Siege Log comment thread narrates the day with dethrones, siege milestones and a closing recap, so the comments read like a running match report.

Beat their score in 45 seconds and the throne is yours, and your run becomes the replay everyone else has to beat.

The fighting is a chain puzzle. Tap a column to drop a crest. When three matching crests touch they pop, everything above falls, and a new match makes a chain.

You play against the current champion's ghost. The champion's run plays back as a ghost, and every time it chained, boulders come flying at you. You see it happen: "Old Garran 4 CHAIN +288" pops up on your side, and the warning names the chain that sent the volley. Boulders hang above your board for 3 seconds. Each step of a chain you make in that window smashes more of them (1, then 2, then 3), so building chains is also how you defend, and whatever you can't clear lands on your stack. A row also rises every 7 seconds, and if the board overflows you're out. The last 10 seconds are the Last Stand, where every pop scores x1.5 for you and the ghost alike, so a run can still turn at the end. Beat the ghost's score and you take the throne, and your run becomes the ghost everyone else races for the rest of the day.

During a run the game calls it when the lead changes hands ("YOU LEAD!"), shows the gap at 15 and 30 seconds, and flags "NECK AND NECK" when it's close late.

Each day starts with Old Garran on the throne, a bot I tuned to be beatable so the first player of the day has somebody to fight. Day 1 was Dec 7, 2026.

A new post goes up daily at 00:05 UTC. Everyone gets the same opening board and piece sequence (rising rows adapt to your stack), with a twist from a 5-day cycle (on Sappers days a row rises every 6 seconds instead of 7). You get 3 sieges a day, and each day has a small optional goal. There's one result card. It leads with the honest margin ("Lost by 236. You led for 27.7s."), then your best chain, rank and streak, and one main button: Share to the Siege Log. Sharing posts a line like "Throne of Chains Day 3: 2,123 vs 1,980 (+143). Took the throne. Streak 4." from your own account, so the comments read like a scoreboard without spoiling the board. After your third siege the card tells you tomorrow's twist and who holds the throne now.

A stickied Siege Log comment gets a reply from the app when someone is dethroned (the first 5 changes of a day, then at most one an hour), and another when the day closes at 02:05 UTC with the final champion and top 3. The champion gets a crown flair. It also marks the day's siege count when it reaches 5, 10, 25 and so on, naming the player who fought that siege, and the result card tells you which siege of the day yours was. Close finishes and comebacks get their own share line ("Stole the throne by 12."). Each day's final champion also goes into the Hall of Kings, a permanent list (the latest 14 show on the result card), so a good day stays on record after the daily board resets.

Streaks count any day you play, not just wins, and earn titles at 3, 7 and 14 days (Besieger, Siege Veteran, Warlord). A missed day shows "Best streak 6. New streak: Day 1." instead of a loss message. Titles are cosmetic on purpose: no power-ups for loyalty, so a newcomer on day 10 faces exactly what a regular does.

### Inspiration

I grew up playing chain-combo puzzles on my phone, and my favorite part was the half second where you can see a chain lining up and know it's going off whether you like it or not. Daily posts give everybody the same board, but all you see of the others is a number, and I wanted to feel their chains land on my side.

### How I built it

It's Devvit Web with Phaser 4, Hono and Redis. Art is drawn in code and the sound is synthesized, so there are no asset files (so the boulders are plain grey shapes).

The engine is plain TypeScript in `src/shared`, shared by client and server, with a fixed tick and integer scoring so a day's board is identical on every phone. A ghost is stored as a short list of events (time, chain length, score) instead of taps, and the client rebuilds the attacks from it. Taking the throne is a Redis compare-and-set, so two people finishing at once can't both end up on it.

A run is 45 seconds because that's about six rising rows, enough pressure to matter, and three tries still fit in a scroll break. Rows rise on a timer because my first version raised one every 4 moves, and in my balance sim a careful bot got knocked out 95% of the time, usually around 14 seconds in, while fast tappers drowned themselves. Old Garran thinks about 5 seconds per move but speeds up when he has an attack ready.

Two-piece drops with rotation were too fiddly on a phone, and a "chain freeze" that paused the clock during chains made the two clocks disagree. I also dropped a +300 parry bonus once I realized people with more incoming attacks could farm it.

### Challenges

The first house ghost was way too strong. It thought for about 1 second per move with a 2-ply search, and simulated newcomers beat it only 0 to 15% of the time. The first volley could also land at 2.6 seconds, before you knew where to tap. So I made the ghost hold its fire for the first 8 seconds, spaced early volleys at least a cooldown apart, warned about the first one a countdown early, and slowed the ghost to about 5 seconds per move with some deliberately second-best moves. In simulation a casual player (about 1.2 seconds per move) now wins about 57% of the time, and a beginner who misplays about 40%. I don't have real-player numbers yet.

Fun was the third problem. My own sims showed tapping fast beat planning chains, boulders almost never landed, and the biggest moment of a run was the hinted opening chain at 3 seconds. So from Dec 9 the rules changed: chain steps smash boulders instead of single crests, and the Last Stand gives the run a real ending. Chain builders now lead greedy tappers by about 11% instead of 7%, about 2.6 boulders land per game instead of 1.6, and beginners get knocked out no more often than before (24%). The rules are versioned by day, so Dec 7 and 8 kept the old rules and their stored runs still validate.

Trusting the client was the other hard part. The server doesn't replay taps, it checks that a submitted timeline is possible: the rules version matches, times and scores never go backwards, events aren't too close together, and chain and score stay under what the rules allow. A full replay is still on my list.

### Accomplishments

The full ghost duel works end to end. On my test subreddit a server self-test passes 13 of 13 checks, including the stickied comment, the flair, the Redis compare-and-set and the Hall of Kings write, and all 84 unit tests pass.

I built all of it during the hackathon: the first commit was Dec 5, 2026. It isn't a port of an existing game.

### What I learned

Getting hit by someone's chains is a lot more tense than chasing a number. New players also need a quiet start, and the grace period plus a gentler Old Garran did more for first games than any scoring tweak I tried.

### What's next

The known gap is trust: the server checks that a run's timeline is possible but doesn't replay the taps, so a determined cheater could submit a forged timeline that passes. Server-side re-simulation of runs is the first thing I'd build. After that I'd like a throne per subreddit and more twists. For now it's installed on my test subreddit, which has under 200 members, and the app isn't published.
