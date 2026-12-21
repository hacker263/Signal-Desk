import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateSignal, monitorSession, buildHelper } from '../src/win-session.mjs';

const now = Date.parse('2026-12-19T10:00:00Z');
const signal = (label, stamp = now, previous = null) => evaluateSignal(stamp + ' ' + label, now, previous);

test('Windows session requires a connected desktop and accepts only known states', () => {
  for (const label of ['unknown', 'locked', 'protected', 'noninteractive', 'disconnected', 'malformed', 'toString'])
    assert.equal(signal(label).ok, false, label);
  assert.equal(signal('active').ok, true);
  assert.equal(signal('active-basic').ok, true);
  assert.equal(evaluateSignal('active', now).ok, false);
});

test('discard pre-sleep, future and interrupted desktop heartbeats, recover on fresh signal', () => {
  assert.equal(signal('active', now - 60000).ok, false);
  assert.equal(signal('active', now + 1000).ok, false);
  assert.equal(signal('active', now, now - 10000).ok, false);
  assert.equal(signal('active', now, now + 5000).ok, false);
  assert.equal(signal('active', now, now - 1000).ok, true);
});

test('helper build accepts only named in-repository programs', async () => {
  await assert.rejects(buildHelper('../untrusted'), /Windows helper/);
});

test('read-only Windows monitor returns a bounded state and stops', {skip: process.platform !== 'win32', timeout: 22000}, async t => {
  let stop;
  t.after(() => stop?.());
  const state = await new Promise(resolve => { stop = monitorSession(resolve); });
  assert.equal(typeof state.ok, 'boolean');
  assert.doesNotMatch(state.reason, /monitor unavailable/i);
  assert.ok(Number.isFinite(Date.parse(state.at)));
  stop();
});
