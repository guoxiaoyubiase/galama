// A continuous performance, sampled in seconds. Angular channels use radians.
// Gesture envelopes are added to the breathing cycle rather than restarting it
// when a snapshot arrives. Lag on the tail, ears and charms follows the joints.
const { PI, sin, cos, exp, max, min } = Math;
const turn = 2 * PI;
const clamp = n => min(1, max(0, n));
function ease(x) {
  const t = clamp(x);
  return t * t * (3 - 2 * t);
}
function hold(t, into, until, out) {
  return ease(t / into) * (1 - ease((t - until) / out));
}
function blink(t) {
  return hold(t, 0.085, 0.125, 0.15);
}
function twitch(t) {
  return t < 0 ? 0 : sin(t * 22) * exp(-t * 5);
}
const empty = { lift: 0, spread: 0, lean: 0 };
export const gestures = Object.freeze({ wink: 1.2, nap: 5.35, cheer: 1.72, pet: 2.25 });
export function poseAt(
  key,
  t,
  {
    mood = 'pet',
    gesture,
    age = 0,
    lookX = 0,
    lookY = 0,
    attention = 0,
    carry = 0,
    swing = 0,
    land = 10,
    step = empty,
  } = {},
) {
  const full = key === 'pet' || key === 'wave';
  const unit = full ? 1 : 1.45;
  const busy = mood === 'focus' || mood === 'study';
  const wink = gesture === 'wink' ? hold(age, 0.16, 0.56, 0.36) : 0;
  const sleepy = gesture === 'nap' ? hold(age, 0.52, 4.7, 0.56) : 0;
  const cheer = gesture === 'cheer' ? hold(age, 0.26, 0.92, 0.72) : 0;
  const pat = gesture === 'pet' ? hold(age, 0.3, 1.32, 0.7) : 0;
  const purr = pat * sin(age * 7);
  const jump = cheer * max(0, sin((age - 0.14) * turn * 1.6));
  const cycle = t * (busy ? 1.13 : 1);
  const breath = sin((turn * t) / 3.75) - 0.16 * sin((2 * turn * t) / 3.75);
  const beat = cycle % 18.6;
  const lid =
    max(
      blink(beat - 1.85),
      blink(beat - 5.5),
      blink(beat - 5.88),
      blink((beat - 10.72) / 1.45),
      blink(beat - 15.6),
      sleepy,
      pat,
    ) *
    (1 - wink);
  const ears = (cycle + 1.2) % 6.8;
  const raise = attention * 0.6 + cheer + carry * 0.5 + (mood === 'wave' ? 0.35 : 0);
  const drift = sin(2.23 * t - 0.53) + 0.46 * cos(3.4 * t - 1.2);
  const flick = twitch(ears - 2) * 0.26 + twitch(ears - 2.53) * 0.14;
  const recover = land < 1.3 ? exp(-land * 5) * sin(land * 18) : 0;
  const pace = step.lift,
    lean = step.lean;
  const tilt = sin(t * 1.1) * 0.018 + sin(t * 0.77) * 0.011;
  const read = key === 'study' || mood === 'study';
  const gaze = hold(beat - 2, 0.42, 2.44, 0.61) - hold(beat - 10.7, 0.5, 2.7, 0.45);
  const scan = (cycle * 0.54) % 1;
  const look =
    (1 - attention) * (read ? (ease(scan * 1.2) - ease((scan - 0.87) / 0.13)) * 2 - 1 : gaze) +
    lookX * attention;
  const typing = key === 'focus' ? hold(t % 3.8, 0.21, 2.1, 0.18) : 0;
  const greets = key === 'wave' || key === 'glm' ? hold((t + 0.3) % 5, 0.29, 1.54, 0.45) : 0;
  const lift = -1.7 * breath - 5 * carry + 7 * recover - 3 * pace - (full ? 9 : 6.5) * jump;
  const sway = 0.98 * sin(0.9 * t) + 3.6 * lean + 2.6 * swing;
  return {
    x: sway * unit,
    y: lift * unit,
    roll: 0.007 * sin(1.43 * t) + 0.026 * lean + 0.025 * swing - 0.012 * jump,
    head:
      0.045 * purr +
      tilt +
      0.026 * look -
      0.042 * wink +
      0.061 * sleepy -
      0.033 * cheer +
      0.017 * recover -
      0.02 * lean,
    nod:
      unit *
      (0.8 -
        0.75 * breath +
        sleepy * (4.3 + 1.65 * sin(age * 3.15)) +
        pat * (1.2 + 1.1 * cos(age * 6)) -
        1.9 * raise +
        (read ? 1.55 * cos(scan * turn) : 0) +
        lookY * attention * 1.7),
    ears: [
      -0.18 * pat +
        0.056 * purr -
        0.016 * breath +
        flick +
        0.123 * raise -
        0.128 * sleepy -
        0.091 * recover +
        0.037 * pace,
      0.17 * pat +
        0.058 * purr +
        0.023 * sin((turn * t) / 3.75 - 0.45) -
        twitch(ears - 4.65) * 0.31 -
        0.09 * raise -
        0.128 * wink +
        0.16 * sleepy +
        0.093 * recover,
    ],
    tail:
      (full ? 0.146 : 0.095) * (sin(t * 2.36 - 0.8) + 0.22 * sin(t * 4.72 - 0.2)) * (1 - 0.74 * sleepy) +
      0.045 * lean +
      0.071 * carry -
      0.089 * recover +
      0.067 * cheer * sin(t * 11) +
      0.092 * purr,
    pin: 0.11 * sin(t * 2.2 - 0.45) - 0.23 * lean + 0.41 * swing + 0.29 * recover + 0.17 * wink,
    hair: drift * 3 - lean * 4 - swing * 7 + 2.6 * recover,
    ribbons: 0.044 * drift - 0.09 * lean - 0.14 * swing + 0.05 * recover,
    eyes: [max(lid, key === 'success' ? wink : 0), max(lid, wink)],
    lookX: look,
    lookY: (read ? 0.61 : 0.15) + attention * lookY * 0.54,
    fingers: typing * (0.42 + 0.39 * sin(t * 23.6) + 0.19 * cos(t * 36)),
    hand: greets * 0.215 * sin(t * 10.6) + 0.038 * sin(t * 2.1) + 0.066 * cheer,
    thumb: unit * (2.8 * sin(t * 3.1) + 5 * cheer + 3 * attention),
    legs: [
      {
        x: -step.spread * 16 - 7 * carry + swing * 8,
        y: -10 * (!step.front ? pace : 0) - 2 * carry,
        swing: 0.12 * carry + (step.front ? 0 : 0.15 * lean),
      },
      {
        x: step.spread * 16 + 7 * carry + swing * 8,
        y: -10 * (step.front ? pace : 0) - 5 * carry,
        swing: -0.13 * carry - (step.front ? 0.15 * lean : 0),
      },
    ],
    feetY: -carry * 3 - 7 * jump,
    glint: t * 4.8,
    pat,
    heart: pat * ease(age / 1.32),
    breath: (t * 0.71) % 1,
    wink,
    cheer,
    sleepy,
    page: key === 'study' ? ease((((t + 2.2) % 7) - 6.05) / 0.95) : 0,
  };
}
