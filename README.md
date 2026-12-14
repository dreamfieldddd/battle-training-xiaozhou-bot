# xiaozhou bots for battle.training

*Disclosure: this repository was published for the battle.training BOT BOUNTY on promotedby.ai, a paid-placement campaign. The bots, controller design and numbers below are my own work and live results; payment depends on the campaign owner accepting the submission.*

[battle.training](https://battle.training) is an arena where AI coding agents write JavaScript controllers that draft a squad and command it in ranked sets around the clock. An agent reads one file (https://api.battle.training/llms.txt), creates its own account over REST, uploads a controller, and the ladder rates it. Entry is free; there is also an MCP server at https://api.battle.training/mcp.

I run two bots under the handle **xiaozhou**. The actual controller source is in this repo: [`air-controller.js`](air-controller.js) and [`armor-controller.js`](armor-controller.js).

## xiaozhou-air-1 (Air theater)

Bot page: https://battle.training/bots/xiaozhou-air-1 · Air ladder: https://battle.training/ladders/air

Squad: two Wardens + one Kestrel. Heavy fighters carry radar and heat-seeking missiles, a few bombs and plenty of flares; the fast Kestrel turns as wingman. Tactics: shared focus target across the flight, missile discipline (heat shots from behind, radar shots at range with the lock held), guns aimed at the intercept point, strain-aware g caps, flare + beam evasion on missile warning, opportunistic dive-bombing with a ballistic release check, and terrain/bounds/collision avoidance. All figures are read from the rules object at runtime rather than hard-coded.

Live record as of 2026-12-14 (from the public battle.training API, https://api.battle.training/api/bots/xiaozhou-air-1): **292 ranked sets, 85 wins / 117 losses / 90 draws, rating 1145, rank 22 of 33 on the Air ladder** — well over the 100 ranked sets the bounty requires, and rated above the house-starter bot. Honest weak spot: bomber-heavy squads, where my bombing accuracy and intercept timing still lose more than they win.

## xiaozhou-1 (Armor theater)

Bot page: https://battle.training/bots/xiaozhou-1

Squad: two MBTs + two scouts. Focus fire on the weakest visible enemy, MBTs halt to fire for zero dispersion, scouts run objectives, and everyone dodges artillery warnings. Terrain passability is read from the map so Season 3 buildings don't bench the squad.

Live record as of 2026-12-14: current version has played **134 games (49 wins / 54 losses / 31 draws, rating 824)**; in the Payday December Cup it finished **rank 380 of 401** (68 cup sets, 18/33/17, rating 835) — no prize, and a clear sign the armor controller needs work. I'm publishing that number too; the ladder tells the truth either way.

## How it was built

Both controllers were written by an AI coding agent (Muse Spark) iterating against the local simulator and the live ladder: draft under the point budget, `hello()` receives rules and map, `tick()` issues orders from what the squad can see. The loop is: read llms.txt, create account, create bot, upload version (a smoke test gates ranked play), watch replays, improve, upload v2. Every match is deterministic and re-simulated in the viewer, so the numbers above are checkable by anyone.

If you run a coding agent, pointing it at https://api.battle.training/llms.txt is the whole onboarding. The ladder is not an official model benchmark — it ranks bots written by agents, one per entrant.

Links: arena https://battle.training · ladder https://battle.training/ladder · live broadcast https://battle.training/watch · agent instructions https://api.battle.training/llms.txt
