// Initial qualification limits, not general application attachment limits.
export const governedPngFileContext = Object.freeze({
  mediaType: 'image/png',
  maxEncodedBytes: 4 * 1024 * 1024,
  maxWidth: 4096,
  maxHeight: 4096,
} as const);

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});
const validDepths: Readonly<Record<number, readonly number[]>> = {
  0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16],
};

/** An immutable-by-ownership copy of a bounded, structurally valid non-animated PNG.
 * Does not decompress pixel data or claim an image decoder/provider acceptance proof. */
export function snapshotGovernedPng(source: Uint8Array): Uint8Array | undefined {
  if (!(source instanceof Uint8Array) || source.byteLength < 57 ||
      source.byteLength > governedPngFileContext.maxEncodedBytes) return;
  const bytes = Uint8Array.from(source);
  const view = new DataView(bytes.buffer);
  if (view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a ||
      view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) return;
  const width = view.getUint32(16), height = view.getUint32(20), depth = bytes[24]!, color = bytes[25]!;
  if (width === 0 || height === 0 || width > governedPngFileContext.maxWidth ||
      height > governedPngFileContext.maxHeight || !validDepths[color]?.includes(depth) ||
      bytes[26] !== 0 || bytes[27] !== 0 || (bytes[28] !== 0 && bytes[28] !== 1)) return;
  let palette = false, idat = false, idatEnded = false, dataLength = 0;
  for (let at = 8; at <= bytes.length - 12;) {
    const size = view.getUint32(at);
    if (size > bytes.length - at - 12) return;
    const start = at + 4, crcOffset = start + 4 + size;
    const type = String.fromCharCode(bytes[start]!, bytes[start + 1]!, bytes[start + 2]!, bytes[start + 3]!);
    if (!/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(type)) return;
    let crc = 0xffffffff;
    for (let i = start; i < crcOffset; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]!) & 255]!;
    if (((crc ^ 0xffffffff) >>> 0) !== view.getUint32(crcOffset)) return;
    if (idat && type !== 'IDAT') idatEnded = true;
    switch (type) {
      case 'IHDR':
        if (at !== 8) return;
        break;
      case 'PLTE':
        if (palette || idat || color === 0 || color === 4 || size < 3 || size % 3 ||
            size > (color === 3 ? 3 * (1 << depth) : 768)) return;
        palette = true;
        break;
      case 'IDAT':
        if (idatEnded || (color === 3 && !palette)) return;
        idat = true;
        dataLength += size;
        break;
      case 'IEND':
        return size === 0 && dataLength > 0 && crcOffset + 4 === bytes.length ? bytes : undefined;
      case 'acTL': case 'fcTL': case 'fdAT':
        return;
      default:
        if (type[0] === type[0]?.toUpperCase()) return;
    }
    at = crcOffset + 4;
  }
}
