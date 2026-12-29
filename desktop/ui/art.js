import { act } from './bridge.js';

// The small sidebar icon ships with the frame. Full poses load on demand,
// independent of the chat host. A late reply must never undo a newer pose.
const fallback = document.getElementById('avatar').src;
const images = new Map();
export async function showArt(img, key) {
  if (img.dataset.pose === key) return;
  img.dataset.pose = key;
  if (!images.has(key)) images.set(key, act('portrait', { key }));
  const request = images.get(key);
  function failed() {
    if (images.get(key) === request) images.delete(key);
    if (img.dataset.pose !== key) return;
    // Let the next render retry the same pose after a read or decode failure.
    delete img.dataset.pose;
    delete img.dataset.art;
    img.onerror = null;
    img.src = fallback;
  }
  const src = await request.catch(failed);
  if (img.dataset.pose !== key) return;
  img.onerror = failed;
  img.dataset.art = key;
  img.src = src;
}
