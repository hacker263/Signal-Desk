import { execFile, spawn } from 'node:child_process';
import { mkdtemp, rm, rmdir, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';

const exec = promisify(execFile);
const tools = fileURLToPath(new URL('../tools/', import.meta.url));
const ttl = 3500;
const reasons = {
  active: 'Windows session active',
  'active-basic': 'Connected session and active input desktop',
  locked: 'Windows session locked',
  protected: 'Input desktop locked or unavailable',
  disconnected: 'Windows session disconnected',
  noninteractive: 'Windows interactive sign-in required',
  unknown: 'Windows session state unavailable',
  failed: 'Windows session monitor unavailable. Check .NET Framework and local app policy.',
  stale: 'Windows heartbeat interrupted. Check sleep or clock changes.'
};

// Use the local Windows compiler and fixed project sources only. This helper
// requires no global install, administrator rights or PowerShell policy edits.
export async function buildHelper(name) {
  if (process.platform !== 'win32' || !['WindowCheck', 'FixtureWindows'].includes(name))
    throw new Error('A Windows helper is required');
  const base = join(process.env.SystemRoot, 'Microsoft.NET');
  const locate = dir => join(base, dir, 'v4.0.30319', 'csc.exe');
  let compiler = locate('Framework64');
  try { await access(compiler); } catch { compiler = locate('Framework'); }
  const dir = await mkdtemp(join(tmpdir(), 'FlightRecorder-'));
  const exe = join(dir, name + '.exe');
  const cleanup = async () => {
    await rm(exe, { force: true, maxRetries: 3 }).catch(() => {});
    await rmdir(dir).catch(() => {});
  };
  try {
    await exec(compiler, ['/nologo','/target:exe','/optimize+', '/out:' + exe, join(tools, name + '.cs')],
      { cwd: dir, windowsHide: true, timeout: 15000, maxBuffer: 16384 });
    return { exe, cleanup };
  } catch {
    await cleanup();
    throw new Error(reasons.failed);
  }
}

function result(code, now) {
  return {
    ok: code === 'active' || code === 'active-basic',
    reason: Object.hasOwn(reasons, code) ? reasons[code] : reasons.unknown,
    at: new Date(now).toISOString(),
  };
}

export function evaluateSignal(line, now = Date.now(), previous = null) {
  const parts = /^(\d{13}) ([a-z-]+)$/.exec(line);
  if (!parts) return result('unknown', now);
  const age = now - Number(parts[1]);
  if (age < -250 || age > ttl || (previous !== null && (now < previous || now - previous > ttl)))
    return result('stale', now);
  return result(parts[2], now);
}

// Every reading is local. Never treat an active desktop as proof of fresh
// rounds. The capture worker must independently confirm browser evidence.
export function monitorSession(onStatus) {
  let stopped = false, helper, child, watchdog, retry, last, previous, failures = 0;
  function send(status) {
    if (stopped || status.reason === last) return;
    last = status.reason;
    onStatus(status);
  }
  function start() {
    if (stopped) return;
    const worker = child = spawn(helper.exe, [String(process.pid)], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    });
    previous = null;
    const lines = createInterface({ input: worker.stdout, crlfDelay: Infinity });
    lines.on('line', line => {
      const now = Date.now();
      send(evaluateSignal(line, now, previous));
      previous = now;
    });
    const startup = Date.now();
    watchdog = setInterval(() => {
      const age = Date.now() - (previous ?? startup);
      if (age > ttl || age < 0) send(result('stale', Date.now()));
      if (age > 15000) worker.kill();
    }, 1000);
    worker.once('error', () => send(result('failed', Date.now())));
    worker.once('close', () => {
      lines.close();
      clearInterval(watchdog);
      child = null;
      if (stopped) return void helper.cleanup();
      send(result('failed', Date.now()));
      if (failures < 3) retry = setTimeout(start, [1000, 3000, 10000][failures++]);
      else void helper.cleanup();
    });
  }
  buildHelper('WindowCheck').then(built => {
    helper = built;
    if (stopped) return void helper.cleanup();
    start();
  }).catch(() => send(result('failed', Date.now())));
  return () => {
    if (stopped) return;
    stopped = true;
    clearInterval(watchdog);
    clearTimeout(retry);
    if (child) child.kill();
    else if (helper) void helper.cleanup();
  };
}
