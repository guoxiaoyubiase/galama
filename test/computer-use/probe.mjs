// A real WinForms window in a second process. Test controls can inspect
// state or hide / stall the test window. All actions use the production helper.
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { toolchain } from '../../desktop/host/native.mjs';

export async function probe(name = 'Galama Check ' + randomUUID().slice(0, 8), program = 'WindowProbe') {
  assert.match(program, /^(?:Window|Notes|Preview)Probe$/);
  const parent = await realpath(tmpdir());
  const dir = await mkdtemp(join(parent, 'galama-probe-'));
  const exe = join(dir, program + '.exe');
  const { csc, args } = await toolchain('v4.0.30319').catch(() => toolchain('v3.5'));
  const env = {};
  for (const key of ['SystemRoot', 'SystemDrive', 'WINDIR', 'PATH', 'TEMP', 'TMP'])
    env[key] = process.env[key];
  const opts = { cwd: dir, windowsHide: true, env };
  let child, closed;
  async function close() {
    if (child) {
      child.stdin.end();
      await closed;
    }
    assert.ok(dirname(await realpath(dir)) === parent && basename(dir).startsWith('galama-probe-'));
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
  try {
    await promisify(execFile)(
      csc,
      ['/out:' + exe, '/main:WindowProbe', ...args, fileURLToPath(new URL('./Window.cs', import.meta.url))],
      { ...opts, timeout: 18000 },
    );
    child = spawn(exe, [program === 'WindowProbe' ? 'external' : 'surface', name], {
      ...opts,
      stdio: ['pipe', 'pipe', 'inherit'],
      timeout: 185000,
    });
    closed = once(child, 'close');
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
    assert.equal((await lines.next()).value, 'READY');
    return {
      name,
      close,
      async paint(mode) {
        child.stdin.write(mode + '\n');
        assert.equal((await lines.next()).value, 'OK');
      },
      async capturing() {
        assert.equal((await lines.next()).value, 'CAPTURING');
      },
      async more() {
        child.stdin.write('CUSTOM-READ\n');
        const values = (await lines.next()).value.split('|');
        return values.map((s, i) => (i === 0 ? Buffer.from(s, 'base64').toString('utf8') : Number(s)));
      },
      async monitor() {
        child.stdin.write('SCREEN-BOUNDS\n');
        const [width, height, left, top, right, bottom] = (await lines.next()).value.split('|').map(Number);
        return {
          width,
          height,
          hit: ([x, y]) => left <= x * width && x * width < right && top <= y * height && y * height < bottom,
        };
      },
      async checkPointer(target, [x, y]) {
        assert.ok(['TITLE', 'MATCH'].includes(target));
        child.stdin.write(target + '-BOUNDS\n');
        const [left, top, right, bottom, width, height] = (await lines.next()).value.split('|').map(Number);
        assert.ok(
          left < x * width && x * width < right && top < y * height && y * height < bottom,
          JSON.stringify({ target, tip: [x * width, y * height], bounds: [left, top, right, bottom] }),
        );
      },
      async read() {
        child.stdin.write('READ\n');
        const values = (await lines.next()).value.split('|');
        return values.map((s, i) => (i < 2 ? Buffer.from(s, 'base64').toString('utf8') : Number(s)));
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
