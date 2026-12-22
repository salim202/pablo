![Pablo, the card game of memory and fast hands](docs/banner.png)

# Pablo

[![Tests](https://github.com/salim202/pablo/actions/workflows/tests.yml/badge.svg)](https://github.com/salim202/pablo/actions/workflows/tests.yml)

An online card game for 2 to 4 players. You get four face-down cards, look at two of them once, and try to finish with the lowest total. If you remember a card that matches the discard pile, you can throw it out at any moment, as long as you are faster than everyone else.

### [Play the beta in your browser](https://pablo-3wl0.onrender.com)

No account needed. Create a room, send the code to a friend, start. The free server sleeps when nobody is playing, so the first visit can take about a minute.

![A player cuts an opponent's card, with an arrow from the player to the card](docs/cut.png)

## Features

- **Private rooms** with a 4-letter code, and your seat is kept if you lose connection
- **Fair races:** when two players cut at once, the server accounts for each player's connection delay
- **Desktop and phone** layouts, with animations and sound
- **Interactive tutorial** that teaches the game in about two minutes
- **Four languages:** English, German, French and Arabic, including right-to-left layout
- **Pass-and-play mode** on a single device, without a server

<table>
<tr>
<td width="69%"><img src="docs/table.png" alt="Four-player table on desktop with two of the player's cards revealed"></td>
<td width="31%"><img src="docs/phone.png" alt="The same game on a phone during the player's turn"></td>
</tr>
</table>

## How to play

1. **Memorize.** Look at two of your four cards, then they stay face-down.
2. **Take a turn.** Draw a card. Swap it with one of yours, or discard it.
3. **Use powers.** Discarding a drawn 7 lets you peek at your own card, an 8 at an opponent's, and a 9 swaps any two cards unseen.
4. **Cut.** If any card on the table matches the top discard, be the first to hit it. A wrong guess costs you a penalty card.
5. **Call Pablo** when you think you are lowest. Everyone else gets one more turn. By default you need 4 points or fewer to win.

| Card | Points |
|---|---|
| Joker | −1 |
| King of Diamonds | −2 |
| Ace | 1 |
| 2 to 10 | Face value |
| Jack, Queen, other Kings | 10 |

## How it is built

```mermaid
flowchart LR
    A[React client] <-- Socket.IO --> B[Node server<br/>rooms and cut arbiter]
    B --> C[Rules engine<br/>pure TypeScript]
    D[Android app<br/>Capacitor] <-- Socket.IO --> B
    E[Pass-and-play page] --> C
```

**One rules engine.** All rules live in [`src/shared/engine.ts`](src/shared/engine.ts) as a pure function: state and action in, new state and events out. The online server and the pass-and-play page use the same code.

**No peeking through dev tools.** The server sends each player their own view of the game. A card you have not seen is never in the data your browser receives.

**The fastest click wins, not the fastest connection.** The server measures each player's delay, estimates when a click really happened (with a 150 ms limit), and waits briefly for an earlier click still on its way. See [`src/server/arbiter.ts`](src/server/arbiter.ts).

**Tested.** 187 automated tests cover the rules, the server over real sockets, and the page itself. One plays 300 random games and checks that no card is ever lost or duplicated.

## Run it locally

You need Node.js 20 or newer.

```bash
npm install
npm run dev     # http://localhost:3000
npm test
```

| Folder | Contents |
|---|---|
| `src/shared` | Rules engine, types and network protocol |
| `src/server` | Rooms, sockets, cut arbiter, feedback endpoint |
| `src/ui` | Online client and pass-and-play page |
| `test` | Rules, server and interface tests |
| `android` | Android wrapper |

The server runs as a single Docker container (`Dockerfile`, `render.yaml`). Rooms are kept in memory, so a restart ends running games.

## About

I designed the game and its rules, and built it with Claude as an AI coding assistant. The card art was made with ChatGPT.

© 2026 Salim Gdoura. All rights reserved. You are welcome to read the code and run it locally to try it out. Please ask before reusing the code or art.
