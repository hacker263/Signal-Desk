// A local, labelled operator fixture. No imported game code, images or credentials.
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';

const generated = n => ({
  id: String(880000 + n),
  value: (1 + ((n * 73 + 17) % 713) / 100).toFixed(2),
  cardTime: '12:34:56',
});

export function render({ game, mode, phase, rows }) {
  const main = document.querySelector('main');
  if (!game) {
    const fixture = document.getElementById('fixture');
    fixture.textContent = mode === 'login' ? 'Sign in' : mode === 'unknown-login' ? 'Home' : 'Deposit';
    document.querySelector('#alert').textContent = mode === 'blocked' ? 'Security verification. CAPTCHA' :
      mode === 'mfa' ? 'Enter your one-time password' : mode === 'denied' ? 'Access denied' : '';
    document.querySelector('dialog').open = mode === 'prompt';
    const frames = main.querySelectorAll('iframe');
    if (mode === 'duplicate' && frames.length === 1) {
      main.append(frames[0].cloneNode(true));
    }
    if (mode !== 'duplicate' && frames.length > 1) frames[1].remove();
    frames[0].hidden = mode === 'hidden';
    return;
  }
  const strip = main.querySelector('.payouts-block');
  document.querySelector('#alert').textContent = mode === 'ended' ? 'Session ended' :
    mode === 'game-blocked' ? 'Verify you are human' : '';
  main.querySelector('.game-state').textContent = {
    waiting: 'Waiting for next round', flying: 'Flying', ended: 'Flew away!', unknown: ''
  }[phase] || '';
  if (strip.dataset.key === JSON.stringify([rows, mode])) return;
  strip.dataset.key = JSON.stringify([rows, mode]);
  strip.replaceChildren();
  for (const { id, value, cardTime } of rows) {
    const el = document.createElement('div');
    el.textContent = value + '×';
    el.className = 'payout';
    el.addEventListener('click', () => {
      if (mode === 'no-card') return;
      const dialog = document.createElement('dialog');
      dialog.innerHTML = '<app-fairness><div class="modal-header"><span></span> <b></b> <time></time> <button type="button" class="close" aria-label="Close">×</button></div><div class="modal-body"><p>Server Seed</p><p>Client Seed</p></div></app-fairness>';
      dialog.querySelector('span').textContent = 'ROUND #' + (mode === 'no-id' ? '' : id);
      dialog.querySelector('b').textContent = (mode === 'mismatch' ? '99999.99' : value) + 'x';
      dialog.querySelector('time').textContent = cardTime || '';
      if (mode === 'two-results') dialog.querySelector('b').append(' 7.01×');
      if (mode === 'bad-close') dialog.querySelector('button').textContent = 'Confirm';
      if (mode === 'icon-close') {
        dialog.querySelector('button').removeAttribute('aria-label');
        dialog.querySelector('button').textContent = '';
      }
      dialog.querySelector('button').addEventListener('click', () => dialog.remove());
      main.append(dialog);
      dialog.showModal();
      if (mode === 'unstable') setTimeout(() => {
        dialog.querySelector('span').textContent = 'ROUND #99999999';
      }, 80);
    });
    strip.append(el);
  }
  if (mode === 'overlay') {
    const mask = document.createElement('div');
    mask.style.cssText = 'position:absolute;inset:0;background:#ccd';
    strip.append(mask);
  }
}

export function html(game, title, channel) {
  const cleanTitle = String(title).replace(/[^a-zA-Z0-9 ._-]/g, '').slice(0, 100);
  return `<!DOCTYPE html><html lang="en"><meta charset="utf-8"><title>${cleanTitle}</title>
    <style>
      body { background:#142439; color:#eaf3f9; font:16px system-ui; margin:8px }
      iframe { width:100%;height:66vh;border:0 }
      button, .payout { padding:6px 9px;background:#20435b;color:#c4f1fc;border:0;border-radius:12px }
      .payouts-block { display:flex;flex-wrap:wrap;gap:4px;position:relative }
      .payout { cursor:pointer; font-variant-numeric:tabular-nums }
      dialog { min-width:275px; background:#15314a; color:#fff }
      app-fairness { display:block }
      .modal-header { display:flex;align-items:center;gap:12px }
      .close { min-width:28px;min-height:28px;cursor:pointer }
      .game-state { font-weight:600;font-size:28px }
    </style>
    <body><div id="alert"></div>
    ${game ? '<main><div class="payouts-block"></div><p class="game-state"></p></main>' :
      '<header>LOCAL TEST • No real rounds <button id="fixture">Deposit</button></header><dialog>Unexpected request</dialog><main><iframe src="/provider" title="Test fixture"></iframe></main>'}
    ${channel ? `<script>const updates = new EventSource('/events/${channel}');
    updates.onmessage = e => (${render.toString()})({...JSON.parse(e.data),game:${game}});
    </script>` : '<script src="/runtime.js"></script>'}</body></html>`;
}

export async function startFixture({
  initial = Array.from({ length: 25 }, (_, i) => generated(25 - i)),
  intervalMs = 0, series, mode = 'ready', title = 'Recorder fixture', phase = 'waiting',
} = {}) {
  const channel = randomUUID();
  const clients = new Set();
  const state = { mode, rows: initial.slice(0, 25), phase };
  const send = client => client.write('data: ' + JSON.stringify(state) + '\n\n');
  const notify = () => { for (const client of clients) send(client); };
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.url === '/game' || req.url === '/provider') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(html(req.url === '/provider', title, channel));
    } else if (req.url === '/events/' + channel && clients.size < 8) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      clients.add(res);
      send(res);
      res.once('close', () => clients.delete(res));
    } else { res.writeHead(404).end(); }
  });
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  const push = row => {
    state.rows = [row, ...state.rows].slice(0, 25);
    notify();
  };
  let n = 0;
  const timer = intervalMs > 0 && setInterval(() => {
    if (series && n >= series.length) return clearInterval(timer);
    push(series ? series[n++] : generated(26 + n++));
  }, Math.max(50, intervalMs));
  return {
    url: 'http://127.0.0.1:' + server.address().port + '/game',
    push,
    get rows() { return structuredClone(state.rows); },
    setMode(mode) { state.mode = mode; notify(); },
    setPhase(phase) { state.phase = phase; notify(); },
    async close() {
      clearInterval(timer);
      for (const client of clients) client.end();
      server.closeAllConnections();
      await new Promise(ok => server.close(ok));
    },
  };
}
