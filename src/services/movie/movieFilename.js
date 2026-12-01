import { movieTimestamp } from "@clark/action-recording/timestamp";
export { movieTimestamp };

const QUANTITY_FILENAME_SYMBOLS = Object.freeze({
  M: "M", H: "H", J: "J", E: "E", Bs: "B", Bv: "B", As: "A", Av: "A",
  MHdot: "MH", JEdot: "JE", sigmaRelative: "sigma_rel",
});

/** Capture the actual configured 3D quantities, in group/line order, once.
 * Empty/disabled groups are skipped; B/A in two groups are not repeated.
 */
export function movie3DFilenamePrefix(layers = [], lines = []) {
  const symbols = new Set();
  for (const layer of layers) {
    if (layer?.quantityKey === "none" || (Array.isArray(layer?.selected) && !layer.selected.length)) continue;
    const symbol = QUANTITY_FILENAME_SYMBOLS[layer?.quantityKey];
    if (symbol) symbols.add(symbol);
  }
  for (const line of lines) {
    const symbol = QUANTITY_FILENAME_SYMBOLS[line?.quantityKey];
    if (symbol) symbols.add(symbol);
  }
  return [...symbols, "3d"].join("_");
}

export function movieFilename(prefix, date = new Date()) {
  const term = /^[a-z0-9_-]{1,32}$/i.test(String(prefix ?? "")) ? String(prefix) : "movie";
  return `${term}_${movieTimestamp(date)}.webm`;
}
