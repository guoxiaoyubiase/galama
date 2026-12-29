import { atlas } from './pet-atlas.js';

// Rasterise the authored pieces just once per costume. They are ordinary
// transparent canvas layers, with the original pixels at their native scale.
function piece(img, outline, cut = [], rect = [0, 0, img.naturalWidth, 372]) {
  const [x, y, w, h] = rect;
  const layer = document.createElement('canvas');
  layer.width = w;
  layer.height = h;
  const ctx = layer.getContext('2d');
  ctx.translate(-x, -y);
  if (outline) ctx.clip(new Path2D(outline));
  ctx.drawImage(img, 0, 0);
  ctx.globalCompositeOperation = 'destination-out';
  for (const path of cut) ctx.fill(new Path2D(path));
  return c => c.drawImage(layer, x, y);
}
function pivot(c, x, y, angle) {
  c.translate(x, y);
  c.rotate(angle);
  c.translate(-x, -y);
}
function joint(img, [x, y, path], rect, cut) {
  const draw = piece(img, path, cut, rect);
  return (c, angle, dy = 0) => {
    c.save();
    c.translate(0, dy);
    pivot(c, x, y, angle);
    draw(c);
    c.restore();
  };
}
function fill(c, d, color) {
  c.fillStyle = color;
  c.fill(new Path2D(d));
}
function twinkle(c, x, y, r, phase, color) {
  const f = (0.5 + 0.5 * Math.cos(phase)) ** 2;
  c.save();
  c.translate(x, y);
  c.globalAlpha *= 0.33 + 0.67 * f;
  c.rotate(0.17 * Math.sin(phase));
  const s = r * (0.4 + 0.85 * f);
  c.scale(s, s);
  fill(c, 'M0 -1Q.11 -.12 .82 0Q.11 .12 0 1Q-.11 .12 -.82 0Q-.11 -.12 0 -1', color);
  c.scale(0.53, 0.64);
  fill(c, 'M0 -1Q.1 -.1 .8 0Q.1 .1 0 1Q-.1 .1 -.8 0Q-.1 -.1 0 -1', '#fffdf2');
  c.restore();
}

// Work in a lash-local coordinate system. Only the iris moves within the
// aperture; the lash line is drawn over it and follows the closing eyelid.
function eye(c, img, [x, y, x2, y2, height, arch], lid, dx, dy, smile) {
  const span = x2 - x;
  c.save();
  c.transform(span, y2 - y, 0, height, x, y);
  if (lid < 0.93) {
    c.save();
    c.clip(new Path2D('M.17 .08Q.56 ' + -arch * 1.49 + ' .95 .045Q.65 1.18 .17 .08Z'));
    c.translate(dx * 0.057 * Math.sign(span), dy * 0.065);
    c.transform(
      1 / span,
      (y - y2) / (span * height),
      0,
      1 / height,
      -x / span,
      (((y2 - y) * x) / span - y) / height,
    );
    c.drawImage(img, 0, 0);
    c.restore();
  }
  if (lid > 0.015) {
    const close = arch * (lid - 1) + (0.56 - 0.88 * smile) * lid;
    const skin = c.createLinearGradient(0, -arch - 0.23, 0, 0.74);
    skin.addColorStop(0, '#f2c7bb');
    skin.addColorStop(0.38, '#f9d6cb');
    skin.addColorStop(1, '#ffdcd4');
    c.globalAlpha *= Math.min(1, lid * 5);
    c.beginPath();
    c.moveTo(0.055, -0.05);
    c.quadraticCurveTo(0.49, -arch * 2 - 0.44, 1.028, -0.04);
    c.lineTo(1.025, 0.15 + 0.16 * lid);
    c.quadraticCurveTo(0.5, close * 2 + 0.55 + 1.76 * smile * lid, 0.074, 0.05 + 0.26 * lid);
    c.fillStyle = skin;
    c.fill();
    c.beginPath();
    c.moveTo(-0.006, 0.08);
    c.bezierCurveTo(0.27, 0.12 + close, 0.66, close * 1.31 + 0.14, 1.01, 0.059);
    c.bezierCurveTo(0.69, 0.28 + close * 1.35, 0.34, 0.48 + close, 0.18, 0.33 + close * 0.24);
    c.lineTo(0.072, 0.26);
    c.lineTo(0.143, 0.23);
    c.closePath();
    c.fillStyle = '#271928';
    c.fill();
  }
  c.restore();
}
// A few flyaway strands lag behind the heavier locks. Their roots stay
// pinned below the ear as the weighted ends follow the direction of travel.
function hair(c, x) {
  c.save();
  c.lineCap = 'round';
  for (let i = 0; i < 2; i++) {
    const left = 31 + 7 * i + x * (1 - 0.3 * i);
    c.beginPath();
    c.moveTo(65, 142);
    c.bezierCurveTo(58, 181, left - 16, 185, left, 223);
    c.bezierCurveTo(left + 8, 240, left - 4, 241, 54, 249);
    c.lineWidth = i ? 4 : 2.2;
    c.strokeStyle = '#211e30';
    c.stroke();
    c.lineWidth = 0.68;
    c.strokeStyle = '#625783';
    c.stroke();
  }
  c.restore();
}
function expression(c, full, m) {
  if (!m.sleepy && !m.pat) return;
  c.save();
  const x = full ? 42 : 52;
  if (m.pat) {
    c.globalAlpha = m.pat;
    c.translate(x + 3 * Math.sin(m.heart * 5), (full ? 118 : 143) - 25 * m.heart);
    c.rotate(-0.17);
    const k = (full ? 1 : 1.19) * (0.72 + 0.28 * m.pat);
    c.scale(k, k);
    const heart = new Path2D('M0 10C-23 -5 -7 -16 0 -6C7 -16 23 -5 0 10');
    c.lineWidth = 2;
    c.strokeStyle = '#522947';
    c.stroke(heart);
    c.fillStyle = '#fd8ca9';
    c.fill(heart);
    fill(c, 'M-9 -2Q-8 -8 -4 -6Q-7 -5 -9 -2', '#fff6eb');
  } else {
    for (const phase of [m.breath, (m.breath + 0.5) % 1]) {
      c.save();
      c.globalAlpha = m.sleepy * Math.sin(phase * Math.PI);
      c.translate(x - phase * (full ? 22 : 29), (full ? 133 : 144) - phase * (full ? 49 : 69));
      c.rotate(-0.22 + phase * 0.43);
      const k = 0.6 + 0.75 * phase;
      c.scale(k, k);
      const z = new Path2D('M-5 -6H5L-5 6H5');
      c.lineJoin = c.lineCap = 'round';
      c.strokeStyle = '#372d50';
      c.lineWidth = 5;
      c.stroke(z);
      c.strokeStyle = '#ebe5ff';
      c.lineWidth = 2.6;
      c.stroke(z);
      c.restore();
    }
  }
  c.restore();
}
function leaf(c, progress) {
  if (progress <= 0 || progress >= 1) return;
  const a = progress * Math.PI;
  const rise = Math.sin(a),
    dx = Math.cos(a);
  c.save();
  c.translate(170, 291);
  c.globalAlpha *= Math.min(1, 7 * rise);
  const shade = c.createLinearGradient(0, -5, 75 * dx, -42 * rise);
  shade.addColorStop(0, '#b6a39a');
  shade.addColorStop(0.46, '#fff6e5');
  shade.addColorStop(1, '#f2ded0');
  c.beginPath();
  c.moveTo(0, 0);
  c.quadraticCurveTo(26 * dx + 15 * rise, -33 - rise * 77, 88 * dx, -30 - rise * 33);
  c.lineTo(89 * dx - 16 * rise, -24 - rise * 5);
  c.quadraticCurveTo(34 * dx, -22 - rise * 29, 0, 0);
  c.closePath();
  c.fillStyle = shade;
  c.fill();
  c.strokeStyle = '#a79899';
  c.lineWidth = 0.85;
  c.stroke();
  c.restore();
}
function boots(img, rig) {
  const hem = rig.hem;
  return rig.feet.map((x, i) => {
    const top = hem + 2;
    const mid = Math.round((rig.feet[0] + rig.feet[1]) / 2);
    const draw = piece(img, null, [], [i ? mid : mid - 26, top, 26, 372 - top]);
    return (c, { x: dx, y: dy, swing }, lift) => {
      c.save();
      c.translate(dx, dy + lift);
      pivot(c, x, hem + 30, swing);
      // Stocking behind the skirt, revealed when a foot is planted.
      c.fillStyle = '#e1cfdd';
      c.strokeStyle = '#43384c';
      c.lineWidth = 1;
      c.beginPath();
      c.moveTo(x - 11, hem - 24);
      c.lineTo(x - 9, top + 4);
      c.lineTo(x + 9, top + 4);
      c.lineTo(x + 11, hem - 24);
      c.closePath();
      c.stroke();
      c.fill();
      draw(c);
      c.restore();
    };
  });
}

export function createRig(img, key) {
  const r = atlas[key];
  const full = !!r.hem,
    width = img.naturalWidth;
  if (width !== (full ? 248 : 372) || img.naturalHeight !== 372) throw new Error('Unexpected PET artwork');
  const [nx, ny] = r.neck;
  const stars = r.stars || [];

  const hand = r.hand && joint(img, r.hand, [0, r.hand[1] - 90, key === 'focus' ? 210 : 125, 110]);
  const holes = stars.map(([x, y, d]) => {
    const w = d * 0.88,
      h = d * 1.23;
    return 'M' + x + ' ' + (y - h) + 'l' + w + ' ' + h + 'l' + -w + ' ' + h + 'l' + -w + ' ' + -h + 'Z';
  });
  const ties =
    key === 'pet'
      ? [
          [118, 229, 'M114 229L124.5 227L117 266L109 276L110 262L99 256Z'],
          [133, 229, 'M125 226L137 228L151 256L140 262L142 276L134 267Z'],
        ]
      : [];
  const ribbons = ties.map(j => joint(img, j, [96, 222, 60, 57]));
  const behind = [r.tail[2], ...holes, ...ties.map(t => t[2])];
  if (r.hand) behind.push(r.hand[2]);
  const legs = full ? boots(img, r) : [];
  const jaw = full
    ? 'M91 114H157V132L140 144L109 141L91 135Z'
    : key === 'focus'
      ? 'M130 180H210L211 218L190 238L135 218Z'
      : 'M123 182H221L217 ' + (ny - 12) + 'L193 ' + (ny + 1) + 'L139 ' + (ny - 11) + 'Z';
  const trim = key === 'pet' ? 'M94 319H140V372H94Z' : 'M95 312L115 311V320L122 319V314H143V372H95Z';
  const rest =
    key === 'focus'
      ? 'M206 232L214 214L224 208L226 185Q229 181 231 186L241 210L246 216L232 239L235 249L221 257L210 239Z'
      : null;
  const finger = rest ? piece(img, rest, [], [201, 180, 48, 80]) : null;
  const body = piece(
    img,
    null,
    [jaw, ...behind, ...(full ? [trim] : [])],
    [0, ny - (key === 'focus' ? 38 : 23), width, 410 - ny],
  );
  const ears = r.ears.map(j => joint(img, j, [0, 0, width, ny - 38], holes));
  const head = piece(
    img,
    r.head,
    [...behind, ...r.ears.map(j => j[2]), r.pin[2], ...(rest ? [rest] : [])],
    [0, 0, width, ny + 11],
  );
  const pin = joint(img, r.pin, [r.pin[0] - 18, r.pin[1] - 5, 40, 45]);
  const tail = joint(img, r.tail, [r.tail[0] - 18, ny - 100, width - r.tail[0] + 18, 472 - ny]);
  const grip = key === 'wave' || key === 'glm' || key === 'success';
  return {
    width: full ? 304 : 420,
    height: 414,
    draw(c, m) {
      c.save();
      c.translate((c.canvas.width - width) / 2, full ? 23 : 28);
      for (const [i, foot] of legs.entries()) foot(c, m.legs[i], m.feetY);
      c.save();
      c.translate(m.x, m.y);
      pivot(c, width / 2, full ? 253 : 340, m.roll);
      // The base of the tail passes behind the hair even at full extension.
      fill(
        c,
        full
          ? 'M151 190Q182 154 193 186L208 218L193 240L161 238Z'
          : 'M253 226L290 199L287 205L300 202L323 263L329 291L310 320L250 294Z',
        '#33293c',
      );
      tail(c, m.tail);
      if (full) hair(c, m.hair);
      for (const tie of ties) fill(c, tie[2], '#dfd5e7');
      // Hair, neck and sleeve lining under moving cut lines.
      c.fillStyle = '#2b2536';
      c.fillRect(full ? 69 : 100, ny - 31, full ? 100 : 149, 35);
      c.fillStyle = '#c4837d';
      c.fillRect(nx - (full ? 8 : 12), ny - 17, full ? 18 : 26, full ? 19 : 20);
      if (grip)
        fill(
          c,
          key === 'wave' ? 'M66 154L84 144L88 180L67 182Z' : 'M72 250L89 216L111 283L66 285Z',
          '#252132',
        );
      if (key === 'focus') {
        fill(c, 'M118 341L157 311L198 318L202 352L126 351Z', '#242238');
        fill(c, 'M133 345L199 338L197 351H125Z', '#5a74af');
      }
      body(c);
      for (const [i, ribbon] of ribbons.entries()) ribbon(c, m.ribbons * (i ? 0.83 : 1));
      c.save();
      c.translate(0, m.nod);
      pivot(c, nx, ny, m.head);

      c.fillStyle = '#262132';
      c.beginPath();
      c.ellipse(
        nx - (full ? 3 : 10),
        ny * 0.515,
        full ? 53 : 79,
        full ? 35 : ny * 0.225,
        -0.13,
        0,
        2 * Math.PI,
      );
      c.fill();
      // The tips can fold below the crown. Keep the tuft behind them
      // continuous with the centre parting, including at the widest angle.
      if (full)
        fill(
          c,
          key === 'pet' ? 'M66 70Q80 29 145 38L159 62L88 79Z' : 'M68 72Q97 28 143 46L159 68L91 80Z',
          '#30293c',
        );
      else
        fill(
          c,
          key === 'focus'
            ? 'M103 126Q133 56 191 64Q222 63 244 102L209 116L125 139Z'
            : 'M96 120Q132 50 183 59Q215 60 230 98L215 113L115 128Z',
          '#2a2538',
        );
      fill(c, r.pin[2], '#252054');
      if (key === 'focus') fill(c, 'M202 211L223 180L230 220L215 224Z', '#312a3b');
      for (const [i, ear] of ears.entries()) ear(c, m.ears[i]);
      head(c);
      r.eyes.forEach((e, i) =>
        eye(c, img, e, m.eyes[i], m.lookX, m.lookY, m.pat || (i || key === 'success' ? m.wink : 0)),
      );
      pin(c, m.pin);
      if (m.wink > 0.1)
        twinkle(c, nx + (full ? 50 : 80), ny * 0.79, (full ? 10 : 15) * m.wink, m.glint, '#ffd380');
      c.restore();
      if (finger) finger(c);
      if (hand) {
        if (key === 'focus') hand(c, -0.085 * m.fingers);
        else if (key === 'success') hand(c, m.hand * 0.5, -m.thumb);
        else if (key === 'pet') hand(c, m.hand * 0.6);
        else hand(c, m.hand);
      }
      leaf(c, m.page);
      expression(c, full, m);
      for (const [i, [x, y, d]] of stars.entries())
        twinkle(
          c,
          x,
          y,
          d,
          m.glint + 2.13 * i,
          key === 'focus' || (key === 'glm' && i % 3) ? '#80d6ff' : '#ffbf50',
        );
      if (m.cheer > 0.05)
        for (const i of [-1, 1])
          twinkle(
            c,
            nx + i * (full ? 88 : 130),
            ny * 0.76 - m.cheer * 21,
            m.cheer * 12,
            m.glint + i,
            '#ffcf73',
          );
      c.restore();
      c.restore();
    },
  };
}
