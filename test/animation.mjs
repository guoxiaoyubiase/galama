// Run the real renderer on packaged art, offline and without a window.
// Sample only the actor canvas; nothing here observes a user's screen.
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
const assets = JSON.parse(
  execFileSync(
    'python',
    [
      '-B',
      '-c',
      [
        "import sys,json; sys.path.insert(0,'scripts')",
        'import desktop,bridge',
        "print(json.dumps({k[:-4]:bridge.b64(v) for k,v in desktop.portraits() if k!='sidebar.png'}))",
      ].join('\n'),
    ],
    { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 },
  ),
);
const { outputFiles } = await build({
  stdin: {
    contents: [
      "import {poseAt} from './desktop/ui/pet-motion.js';",
      "import {createRig} from './desktop/ui/pet-rig.js';",
      "import {stride} from './desktop/shared/pet-steps.mjs';",
      "import {motionMask,silhouette,padding} from './desktop/ui/pet-shape.js';",
      'window.motion={createRig,poseAt,stride,motionMask,silhouette,padding};',
    ].join('\n'),
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: 'browser',
  write: false,
});
const browser = await chromium.launch({
  channel: 'msedge',
  headless: true,
  args: ['--disable-background-networking', '--disable-sync'],
});
try {
  const page = await browser.newPage({ offline: true });
  await checkLifetime(page, assets);
  await page.addScriptTag({ content: outputFiles[0].text });
  for (const [key, src] of Object.entries(assets)) {
    const stats = await page.evaluate(
      async ({ key, src }) => {
        const { createRig, poseAt, stride, motionMask, silhouette, padding } = window.motion;
        const img = new Image();
        img.src = 'data:image/png;base64,' + src;
        await img.decode();
        const actor = createRig(img, key);
        const canvas = document.createElement('canvas');
        const w = (canvas.width = actor.width),
          h = (canvas.height = actor.height);
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        // Mix consecutive frames with different phase offsets so a brief
        // flick cannot always land between two sample times.
        const frames = 1440;
        const mask = motionMask(actor, key);
        const regions = [0.75, 1, 1.35].map(scale => {
          const width = Math.round(137 * scale * 1.1),
            height = Math.round(148 * scale * 1.08);
          const rect = { left: 0, top: 0, width, height };
          const bands = silhouette(img, rect, mask);
          const map = document.createElement('canvas');
          map.width = w;
          map.height = h;
          const brush = map.getContext('2d');
          const ratio = Math.min(width / w, height / h);
          for (const { left, top, width: dw, height: dh } of bands) {
            brush.fillRect(
              (left - padding - width / 2) / ratio + w / 2,
              (top - padding - height / 2) / ratio + h / 2,
              (dw + 2 * padding) / ratio,
              (dh + 2 * padding) / ratio,
            );
          }
          return brush.getImageData(0, 0, w, h).data;
        });
        let missed = 0;
        let min = w * h,
          max = 0,
          cut = 0,
          first;
        for (let n = 0; n < frames; n++) {
          const t = n < 240 ? n / 30 : (n * 0.137) % 24;
          const action = ['idle', 'wink', 'pet', 'nap', 'cheer', 'carry', 'release', 'step'][n % 8];
          const signal = {
            mood: key,
            gesture: action,
            age: action === 'nap' ? 2 : (n < 240 ? t : n * 0.0813) % 1.65,
          };
          if (action === 'carry') Object.assign(signal, { carry: 1, swing: Math.sin(t * 7) });
          if (action === 'release') signal.land = t % 0.53;
          if (action === 'step' && actor.width < 400)
            signal.step = stride({ start: 0, step: 32, direction: n % 16 === 7 ? 1 : -1, count: 16 }, n * 30);
          ctx.clearRect(0, 0, w, h);
          actor.draw(ctx, poseAt(key, t, signal));
          const a = ctx.getImageData(0, 0, w, h).data;
          let solid = 0,
            edge = 0;
          for (let i = 3; i < a.length; i += 4) {
            if (a[i] < 96) continue;
            solid++;
            if (!regions[0][i] || !regions[1][i] || !regions[2][i]) missed++;
            const j = i >> 2;
            if (j < w || j >= w * (h - 1) || j % w === 0 || j % w === w - 1) edge++;
          }
          min = Math.min(min, solid);
          max = Math.max(max, solid);
          if (edge) {
            cut++;
            first ??= { action, t, edge };
          }
        }
        return { key, frames, min, max, cut, first, missed };
      },
      { key, src },
    );
    console.log(stats);
    assert.ok(stats.min > 24000 && stats.min / stats.max > 0.85, key + ' － fading or incomplete costume');
    assert.equal(stats.cut, 0, JSON.stringify(stats));
    assert.equal(stats.missed, 0, JSON.stringify(stats));
  }
} finally {
  await browser.close();
}

async function checkLifetime(page, assets) {
  const built = await build({
    stdin: {
      contents: "import {createPlayer} from './desktop/ui/pet-player.js'; window.startPet=createPlayer;",
      resolveDir: process.cwd(),
    },
    bundle: true,
    platform: 'browser',
    write: false,
  });
  // Isolated frame with a portrait-only parent. No process or desktop port.
  await page.evaluate(assets => {
    window.reads = [];
    window.addEventListener('message', e => {
      if (e.data !== 'galama:mount') return;
      const [port] = e.ports;
      port.onmessage = ({ data: { id, name, input } }) => {
        window.reads.push([name, input.action, input.key]);
        const src = assets[input.key];
        if (name === 'action' && input.action === 'portrait' && src)
          port.postMessage({ id, ok: true, value: 'data:image/png;base64,' + src });
      };
    });
    const iframe = document.createElement('iframe');
    iframe.srcdoc = '<img id="avatar" width="120" height="150" alt="pet">';
    document.body.appendChild(iframe);
  }, assets);
  const frame = page.frameLocator('iframe');
  await frame.locator('#avatar').waitFor();
  const body = page.frames().find(f => f.parentFrame());
  await body.addScriptTag({ content: built.outputFiles[0].text });
  const result = await body.evaluate(async keys => {
    const img = document.querySelector('#avatar');
    const pet = window.startPet(img);
    const canvas = document.querySelector('canvas');
    const ctx = canvas.getContext('2d');
    let draws = 0;
    const clear = ctx.clearRect.bind(ctx);
    ctx.clearRect = (...args) => {
      draws++;
      clear(...args);
    };
    const ticks = async n => {
      while (n-- > 0) await new Promise(r => requestAnimationFrame(r));
    };
    const until = async cond => {
      for (let n = 0; n < 120; n++) {
        if (cond()) return;
        await ticks(1);
      }
      throw new Error('PET did not change state: ' + cond + ' ' + img.dataset.art);
    };
    for (let i = 0; i < 10; i++) {
      for (const k of keys) {
        const before = draws;
        pet.show(k, i % 2 ? 'study' : 'pet', true);
        await until(() => img.dataset.art === k && img.complete && !canvas.hidden && draws > before);
      }
      document.body.hidden = true;
      await until(() => canvas.hidden);
      const count = draws;
      await ticks(5);
      if (draws !== count) throw new Error('hidden animation continued');
      document.body.hidden = false;
      await until(() => !canvas.hidden && draws > count);
    }
    const start = draws;
    for (let i = 0; i < 60; i++) {
      pet.show(keys.at(-1), 'pet', true);
      await ticks(1);
    }
    const activeDraws = draws - start;
    canvas.dispatchEvent(new Event('contextlost'));
    if (!canvas.hidden) throw new Error('no static fallback');
    canvas.dispatchEvent(new Event('contextrestored'));
    await until(() => !canvas.hidden);
    pet.show('pet', 'pet', false);
    const stopped = draws;
    await ticks(8);
    return {
      players: document.querySelectorAll('.petFigure').length,
      activeDraws,
      stopped: draws === stopped && canvas.hidden,
    };
  }, Object.keys(assets));
  assert.equal(result.players, 1);
  assert.ok(result.activeDraws > 0 && result.activeDraws <= 60);
  assert.ok(result.stopped);
  assert.deepEqual(
    await page.evaluate(() => window.reads),
    Object.keys(assets).map(k => ['action', 'portrait', k]),
  );
  console.log(
    'PASS 60 pose changes, hidden and disabled suspension, simulated context recovery, one read per portrait',
    result,
  );
}
