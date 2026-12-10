Joe's Lifts tracker front end, served by GitHub Pages.
Data lives in a private Google Sheet behind Apps Script.

Launch: opens today's planned session, else the next upcoming one, else the most recent
past one. Coming back within 3 hours on the same day restores the exact screen first
(typed sets, scroll, tab, rest timer) from saved state, then syncs in the background.
The app shell is cached by a service worker (stale-while-revalidate).

Apps Script: Code.gs and plan.js (as PlanLogic.gs) must be redeployed by hand for the
faster bootstrap, `pick=1` and the per-date `days` summary. The page works without it.

Tests (no network; Apps Script is mocked):
  node test/plan.mjs
  node test/code-gs.mjs <previous Code.gs>      # optional comparison
  npm install --prefix /tmp/probe puppeteer-core
  NODE_PATH=/tmp/probe/node_modules node test/launch.mjs
  NODE_PATH=/tmp/probe/node_modules node test/sw.mjs
  NODE_PATH=/tmp/probe/node_modules node test/session-ui.mjs
  NODE_PATH=/tmp/probe/node_modules node test/races.mjs
