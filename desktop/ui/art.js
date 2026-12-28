import { act } from './bridge.js';

// Main caches compact, high-DPI thumbnails. Full PNGs never enter the JS bundle.
let artwork;
export async function loadArt() {
  artwork = await act('portraits');
}
export const art = key => artwork[key] || artwork.pet;
