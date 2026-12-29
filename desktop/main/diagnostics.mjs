// Extends the stock offline Check.cmd. The caller passes its fresh temporary
// directory. No renderer, saved profile, online provider or user window.
import { app } from 'electron';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, rm, mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { startHost } from './host-client.mjs';

export async function diagnose(test, temp) {
  const resources = process.resourcesPath,
    exe = process.execPath;
  const launcher = join(resources, 'native', 'launch.exe');
  await test('Galama CLI and Win32 launcher', async () => {
    const digest = async file =>
      createHash('sha256')
        .update(await readFile(file))
        .digest('hex');
    assert.equal(await digest(launcher), import.meta.galamaLauncher);
    assert.equal(await digest(join(resources, 'glm', 'zcode.cjs')), import.meta.galamaCli);
    assert.equal(
      execFileSync(launcher, ['--check'], {
        cwd: temp,
        windowsHide: true,
        timeout: 5000,
        encoding: 'utf8',
      }).trim(),
      'galama-launch',
    );
  });
  const dir = await mkdtemp(join(temp, 'galama-'));
  const launch = () =>
    startHost({
      base: app.getAppPath(),
      init: { dir, legacy: join(dir, 'empty'), resources, exe },
      methods: {},
      onEvent() {},
      onExit() {},
    });
  let host;
  const act = (action, data) => host.call('act', { action, ...data }, AbortSignal.timeout(15000));
  try {
    await test('Galama host, Bunny workline and SQLite restart', async () => {
      host = launch();
      const first = await act('snapshot');
      assert.equal(first.modelReady, false);
      assert.equal(first.space.id, first.home);
      await act('saveLine', { name: 'Offline', goal: 'Check', context: 'Local', projects: [] });
      await act('permission', { mode: 'default' });
      await host.close();
      host = launch();
      const reopened = await act('snapshot');
      assert.equal(reopened.home, first.home);
      assert.equal(reopened.permission, 'default');
      assert.equal(reopened.lines.length, 1);
      assert.equal(reopened.lines[0].name, 'Offline');
      assert.equal(reopened.lines[0].id, reopened.pinned);
      assert.equal(reopened.jobs.length, 0);
    });
    await test('Galama .NET UI Automation load', async () => {
      await host.call('checkAutomation', null, AbortSignal.timeout(40000));
    });
  } finally {
    await host?.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}
