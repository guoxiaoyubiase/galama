// Test the exact ZCode CLI provider mapping with a local HTTP sink. No model,
// login data or existing ZCode home participates in this transport check.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join, dirname, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, mkdir, writeFile, readFile, realpath, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { prepareProfile, prepareWorkspace } from '../desktop/host/zcode.mjs';

const program = process.env.GALAMA_TEST_RUNTIME;
assert.ok(program, 'Set GALAMA_TEST_RUNTIME to the built application directory.');
const root = await realpath(process.env.GALAMA_TEST_DIR || tmpdir());
const fixture = await mkdtemp(join(root, 'provider-'));
const bundle = join(program, 'resources');
try {
  for (const level of ['low', 'medium', 'high']) {
    const base = join(fixture, level);
    await mkdir(base);
    const mode = level === 'medium' ? 'produce' : 'inspect';
    const { scratch, user: profile, flags } = await prepareWorkspace(base, bundle, mode);
    const model = 'gpt-6-luna';
    const env = await prepareProfile(profile, bundle, 'local-test-only', model, level);
    const config = JSON.parse(await readFile(env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE, 'utf8'));
    let observe;
    const got = new Promise(resolve => {
      observe = resolve;
    });
    const server = createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end('{"error":{"message":"end of local provider test"}}');
      if (req.url === '/v1/responses') {
        const input = JSON.parse(body);
        const field = input.tools?.find(tool => tool.name === 'Read')?.parameters?.properties?.file_path;
        observe({
          model: input.model,
          level: input.reasoning?.effort,
          absoluteRead: field?.type === 'string' && /absolute path/i.test(field.description),
        });
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    let proc, timer;
    try {
      const provider = config.config.providerConfigRules.providerRules[0].config;
      // The actual environment-backed provider only permits the official URL.
      // Use a separate dummy credential for the loopback fixture.
      delete env.OPENAI_API_KEY;
      provider.access.apiKey = 'local-test-only';
      provider.api.baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1';
      await writeFile(env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE, JSON.stringify(config));
      proc = spawn(
        join(program, 'ZCode-Win7.exe'),
        [
          ...flags,
          join(bundle, 'glm', 'zcode.cjs'),
          '--prompt',
          'Return the number 2.',
          '--cwd',
          scratch,
          '--mode',
          mode === 'inspect' ? 'guarded' : 'edit',
          '--no-color',
        ],
        {
          cwd: scratch,
          env,
          windowsHide: true,
          stdio: 'ignore',
          shell: false,
        },
      );
      const closed = once(proc, 'close');
      const request = await Promise.race([
        got,
        closed.then(() => null),
        new Promise(resolve => {
          timer = setTimeout(() => resolve(null), 45000);
        }),
      ]);
      assert.deepEqual(request, { model, level, absoluteRead: true });
      console.log('PASS actual ZCode CLI request to local test receiver', request);
    } finally {
      clearTimeout(timer);
      if (proc && proc.exitCode === null && proc.signalCode === null) {
        const closed = once(proc, 'close');
        proc.kill();
        await closed;
      }
      server.closeAllConnections();
      server.close();
    }
  }
} finally {
  assert.ok(
    dirname(fixture) === root &&
      basename(fixture).startsWith('provider-') &&
      (await realpath(fixture)) === fixture,
  );
  await rm(fixture, { recursive: true, force: true, maxRetries: 3 });
}
