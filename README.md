# Flight Recorder R6 | Flight Deck checkpoint

Checkpoint saved on 21 December 2026. This working copy uses the R6 Sessions source and retains the R6 feed recovery changes. It contains the normal recorder, local assets, source, tests and synthetic replay.

## Look around without starting a recorder

Open **samples/Flight-Deck-Replay.html** in Chrome or Edge. The ten moments and sample downloads use simulated data. This page runs offline and cannot control a recorder.

- On Overview, select a timing count to inspect the matching recent rounds. Select a multiplier to see its evidence. Left and right arrow keys move between results from the same lane in feed order.
- Press Ctrl+K or / to find a recent round by ID or multiplier. Try #412564 or 1.67x in the replay. Feed order is the default. Round time and verification time are separate views. The recent log covers up to 48 rounds. Use Exports for whole days.
- Health shows separate History and timing status, plus two rows of marks for observed starts and closes. Click a mark to inspect that round. SAST times are screen observations. A missing cue is shown as a dash.
- In the gear menu, switch themes, disable motion, or preview the takeoff. The preview is independent of capture. System reduced motion is respected.
- Exports shows daily lane counts for saved, fully timed and recovered results, sessions and gaps. A daily archive can span multiple sessions. A session receipt is frozen at stop.

## Verification status at checkpoint

- The offline Node suite passed 236 tests and skipped six Windows checks before the final day-preview update. The 19 targeted preview, dashboard and fly-away tests passed after that update. Test execution used Node 24 on Linux. The supplied Windows launcher still requires Node 26.
- A synthetic normal-recorder test verified ten consecutive close-to-next-start measurements and the saved receipt after restart. The measurement resets on loss of frame continuity, an untimed result or interruption. Individual samples, median and range belong to the current run in memory.
- Reviewed Chromium renders of the main pages at desktop and phone widths. Full interaction and Windows acceptance testing are still in progress.
- No live game or Windows lanes were tested for this checkpoint. Covered-window recording and real start/close accuracy remain unverified. Keep the game visible for the first live test.


## Run on Windows

1. Keep the existing recorder and its data in place. When ready to switch, type quit in its console and extract this ZIP to a fresh local folder. Only one recorder can use the local dashboard port 47638.
2. Use Windows x64, Node.js 26 or later and installed Chrome or Edge. Playwright Core is included. Start Flight-Recorder.cmd for both enabled lanes or Lane-A.cmd for A only. This is the normal recorder.
3. Sign in locally if needed. Keep the game visible and restored. Confirm only the correct dedicated window if prompted. If Flight Deck requests a code, type code in the console and use it on this PC only.
4. Type quit to finish the session. Reopen from the same folder to keep its logs. A new extraction has its own .private folder. It does not import any older database, checkpoint or profile.

## What to expect

- After a lost view, restore the game. The recorder reopens visible History cards. Two matching official IDs in the same order resume the original feed. It can use the saved feed positions to find older cards, but it must read the IDs again.
- Duplicate means the other lane continues recording that feed. The returning lane suppresses copies and rechecks its own History.
- Feed confirmation pending means the evidence is incomplete or ambiguous. Leave the view open. A new segment requires a fresh confirmed peer, a distinct ordered History and an actual forward step with the earlier two cards verified again. An unavailable peer or repeated views alone cannot start a new segment.
- A separate segment such as A-2 keeps the old log, receipt and unresolved gap. Late cards keep their feed order across restart. A recovered gap does not split an export session.
- Check Flight Log and Exports. For each session, compare its receipt with its Rounds export. Initial proof of a result needs a visible official ID and final multiplier. Missing start or close observations stay blank.

The bundled tests use isolated data. Live Windows recovery, covered-window recording and live timing require separate confirmation. No bets or credential sharing are needed.
