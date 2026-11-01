# Design prototype

`prototype-v1.html` is the approved clickable prototype ("Console"). It is one self-contained file: open it from the file system. No backend; all data is fictional and kept in the browser tab.

- `?setup` shows the first-run wizard (token `SETUP-LAB-2026`, code `123456`); `?fast` shortens simulated delays; `?static` stops simulated live changes.
- Demo sign-in after signing out: `jooservices@gmail.com` / `password`, code `123456` (local demo only).
- Sources are in `prototype/src`. Rebuild with `node prototype/build.js` (writes `prototype-v1.html`).
- `prototype/test/e2e1.js` is the Playwright suite for the prototype (`node prototype/test/e2e1.js`, 227 checks). It needs Playwright and Chrome on the machine.

The production frontend (`web/`) must match this prototype's shell, tokens and wording.
