import sharp from "sharp";

/** Decode a Google/Strava encoded polyline into [lat, lng] pairs. */
export function decodePolyline(encoded: string): Array<[number, number]> {
  const points: Array<[number, number]> = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  while (index < encoded.length) {
    for (const which of [0, 1] as const) {
      let result = 0;
      let shift = 0;
      let byte: number;
      do {
        byte = encoded.charCodeAt(index) - 63;
        index += 1;
        result |= (byte & 0x1f) << shift;
        shift += 5;
      } while (byte >= 0x20);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 0) lat += delta;
      else lng += delta;
    }
    points.push([lat / 1e5, lng / 1e5]);
  }
  return points;
}

const WIDTH = 640;
const HEIGHT = 400;
const PADDING = 32;

/**
 * Render a route polyline into a PNG thumbnail (route line on a plain
 * background — no external map-tile service or API key required).
 */
export async function renderRoutePng(encodedPolyline: string): Promise<Buffer> {
  const points = decodePolyline(encodedPolyline);
  if (points.length < 2) {
    throw new Error("Polyline has too few points to render");
  }

  // Project lat/lng to x/y. Use a simple equirectangular projection with
  // longitude scaled by cos(mean latitude) so routes are not stretched.
  const meanLat =
    (points.reduce((sum, p) => sum + p[0], 0) / points.length) * (Math.PI / 180);
  const lngScale = Math.cos(meanLat);
  const projected = points.map(([la, ln]) => [ln * lngScale, -la] as const);

  const xs = projected.map((p) => p[0]);
  const ys = projected.map((p) => p[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = maxX - minX || 1e-9;
  const spanY = maxY - minY || 1e-9;

  const innerW = WIDTH - PADDING * 2;
  const innerH = HEIGHT - PADDING * 2;
  const scale = Math.min(innerW / spanX, innerH / spanY);
  const offsetX = PADDING + (innerW - spanX * scale) / 2;
  const offsetY = PADDING + (innerH - spanY * scale) / 2;

  const toSvg = ([px, py]: readonly [number, number]) =>
    `${((px - minX) * scale + offsetX).toFixed(1)},${((py - minY) * scale + offsetY).toFixed(1)}`;

  const path = projected.map(toSvg).join(" ");
  const [startX, startY] = toSvg(projected[0]!).split(",");
  const [endX, endY] = toSvg(projected[projected.length - 1]!).split(",");

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
  <rect width="${WIDTH}" height="${HEIGHT}" fill="#f5f3f0"/>
  <polyline points="${path}" fill="none" stroke="#fc4c02" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="${startX}" cy="${startY}" r="7" fill="#2e7d32" stroke="#ffffff" stroke-width="2"/>
  <circle cx="${endX}" cy="${endY}" r="7" fill="#c62828" stroke="#ffffff" stroke-width="2"/>
</svg>`;

  return sharp(Buffer.from(svg)).png().toBuffer();
}
