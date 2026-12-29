// Run explicitly on a Windows development machine. No external windows are addressed.
import { toolchain, Native } from '../../desktop/host/native.mjs';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';

const run = promisify(execFile);
const dir = await mkdtemp(join(tmpdir(), 'galama-native-test-'));
const helper = new Native();
const options = { cwd: dir, windowsHide: true, timeout: 22000 };
try {
  let count = 0;
  for (const version of ['v3.5', 'v4.0.30319']) {
    const compiler = await toolchain(version).catch(() => null);
    if (!compiler) {
      console.log('unavailable', version);
      continue;
    }
    const exe = join(dir, 'Diagnostic.exe');
    await run(
      compiler.csc,
      [
        '/out:' + exe,
        '/main:Diagnostic',
        ...compiler.args,
        fileURLToPath(new URL('./Diagnostic.cs', import.meta.url)),
      ],
      options,
    );
    await run(exe, [], options);
    console.log(
      version,
      'UIA readback, one preview click, stale text/window, protected and read-only fields OK',
    );
    ++count;
  }
  assert.ok(count);
  const abort = new AbortController();
  let ready = false;
  // Abort during countdown before a single live pointer sample can occur.
  await assert.rejects(
    helper.pick(abort.signal, delay => {
      assert.equal(delay, 5000);
      ready = true;
      abort.abort();
    }),
  );
  assert.equal(ready, true);
  console.log('Release helper handshake and pre-selection cancellation OK');
} finally {
  await helper.dispose();
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}
