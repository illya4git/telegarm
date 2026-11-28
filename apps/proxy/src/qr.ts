import QRCode from 'qrcode';

export interface QrMatrix {
  /** Modules per side. */
  n: number;
  /** One hex string per row, MSB = leftmost module, right-padded to 4 bits. */
  r: string[];
}

/**
 * Encodes `text` as a QR matrix compact enough for the watch: a typical
 * `tg://login?token=…` URL becomes a 29×29 or 33×33 matrix ≈ 300 bytes of JSON.
 * Error correction L keeps the version (and thus module count) minimal; the
 * code is shown on a crisp, static screen, so robustness is not an issue.
 */
export function qrMatrix(text: string): QrMatrix {
  const { size, data } = QRCode.create(text, { errorCorrectionLevel: 'L' }).modules;
  const rows: string[] = [];
  for (let y = 0; y < size; y++) {
    let hex = '';
    for (let x = 0; x < size; x += 4) {
      let nibble = 0;
      for (let b = 0; b < 4; b++) {
        const col = x + b;
        nibble = (nibble << 1) | (col < size && data[y * size + col] ? 1 : 0);
      }
      hex += nibble.toString(16);
    }
    rows.push(hex);
  }
  return { n: size, r: rows };
}

/** Decodes rows back into booleans (for tests and the CLI preview). */
export function decodeRows({ n, r }: QrMatrix): boolean[][] {
  return r.map((row) => {
    const bits: boolean[] = [];
    for (const ch of row) {
      const v = parseInt(ch, 16);
      for (let b = 3; b >= 0; b--) bits.push(((v >> b) & 1) === 1);
    }
    return bits.slice(0, n);
  });
}
