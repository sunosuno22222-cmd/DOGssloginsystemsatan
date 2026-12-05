export type CustomEmojiKey = 'caderno' | 'botao' | 'vip' | 'selo';

export const EMOJI_NAMES: Record<CustomEmojiKey, string> = {
  caderno: 's4tan_caderno',
  botao: 's4tan_botao',
  vip: 's4tan_vip',
  selo: 's4tan_selo',
};

function crc32(buf: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      const mask = -(crc & 1);
      crc = (crc >>> 1) ^ (0xedb88320 & mask);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function adler32(buf: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < buf.length; i++) {
    a = (a + buf[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) {
    out[4 + i] = type.charCodeAt(i);
  }
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return out;
}

// Pure Web-Standard zlib stored-block PNG encoder (no Node zlib required)
function encodeRgbaPng(width: number, height: number, pixels: Uint8Array): Uint8Array {
  const stride = width * 4 + 1;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter None
    raw.set(pixels.subarray(y * width * 4, (y + 1) * width * 4), rowStart + 1);
  }

  // Zlib stream: CMF=0x78, FLG=0x01 + uncompressed DEFLATE block + Adler32
  const len = raw.length;
  const nlen = (~len) & 0xffff;
  const zlibData = new Uint8Array(2 + 5 + len + 4);
  const zView = new DataView(zlibData.buffer);
  zlibData[0] = 0x78;
  zlibData[1] = 0x01;
  zlibData[2] = 0x01; // BFINAL=1, BTYPE=00 (stored)
  zView.setUint16(3, len, true);
  zView.setUint16(5, nlen, true);
  zlibData.set(raw, 7);
  zView.setUint32(7 + len, adler32(raw), false);

  const ihdr = new Uint8Array(13);
  const iView = new DataView(ihdr.buffer);
  iView.setUint32(0, width, false);
  iView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  return concatBytes([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlibData),
    pngChunk('IEND', new Uint8Array(0)),
  ]);
}

function createCanvas(size = 64) {
  const data = new Uint8Array(size * size * 4);
  const setPixel = (x: number, y: number, r: number, g: number, b: number, a = 255) => {
    const xi = Math.round(x);
    const yi = Math.round(y);
    if (xi < 0 || yi < 0 || xi >= size || yi >= size) return;
    const idx = (yi * size + xi) * 4;
    data[idx] = r;
    data[idx + 1] = g;
    data[idx + 2] = b;
    data[idx + 3] = a;
  };
  const fillRoundedRect = (
    rx: number,
    ry: number,
    rw: number,
    rh: number,
    radius: number,
    r: number,
    g: number,
    b: number,
    a = 255,
  ) => {
    for (let y = ry; y < ry + rh; y++) {
      for (let x = rx; x < rx + rw; x++) {
        const dx = Math.max(rx + radius - x, 0, x - (rx + rw - 1 - radius));
        const dy = Math.max(ry + radius - y, 0, y - (ry + rh - 1 - radius));
        if (dx * dx + dy * dy <= radius * radius) {
          setPixel(x, y, r, g, b, a);
        }
      }
    }
  };
  const fillCircle = (
    cx: number,
    cy: number,
    rad: number,
    r: number,
    g: number,
    b: number,
    a = 255,
  ) => {
    for (let y = Math.floor(cy - rad); y <= Math.ceil(cy + rad); y++) {
      for (let x = Math.floor(cx - rad); x <= Math.ceil(cx + rad); x++) {
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy <= rad * rad) {
          setPixel(x, y, r, g, b, a);
        }
      }
    }
  };
  return { size, data, setPixel, fillRoundedRect, fillCircle };
}

export function buildEmojiDataUri(kind: CustomEmojiKey): string {
  const c = createCanvas(64);
  if (kind === 'caderno') {
    c.fillRoundedRect(10, 6, 44, 52, 6, 24, 24, 28);
    c.fillRoundedRect(12, 8, 40, 48, 5, 34, 34, 42);
    c.fillRoundedRect(12, 8, 9, 48, 4, 220, 38, 38);
    for (const ry of [14, 24, 34, 44, 52]) {
      c.fillRoundedRect(7, ry - 2, 8, 4, 2, 228, 228, 231);
    }
    c.fillRoundedRect(26, 16, 20, 4, 2, 244, 244, 245);
    c.fillRoundedRect(26, 25, 18, 3, 1, 161, 161, 170);
    c.fillRoundedRect(26, 33, 20, 3, 1, 161, 161, 170);
    c.fillRoundedRect(26, 41, 14, 3, 1, 220, 38, 38);
  } else if (kind === 'botao') {
    c.fillRoundedRect(4, 14, 56, 36, 12, 127, 29, 29);
    c.fillRoundedRect(6, 16, 52, 32, 10, 220, 38, 38);
    c.fillRoundedRect(8, 18, 48, 14, 8, 239, 68, 68);
    c.fillCircle(32, 30, 6, 255, 255, 255);
    c.fillRoundedRect(29, 32, 6, 10, 2, 255, 255, 255);
  } else if (kind === 'vip') {
    c.fillCircle(32, 32, 28, 24, 24, 28);
    c.fillCircle(32, 32, 25, 39, 39, 46);
    c.fillRoundedRect(14, 38, 36, 8, 3, 245, 158, 11);
    for (let y = 18; y <= 38; y++) {
      const progress = (y - 18) / 20;
      const wLeft = Math.floor(1 + progress * 7);
      for (let x = 16; x <= 16 + wLeft; x++) c.setPixel(x, y, 251, 191, 36);
      const wMid = Math.floor(1 + progress * 9);
      for (let x = 32 - wMid; x <= 32 + wMid; x++) c.setPixel(x, y, 251, 191, 36);
      for (let x = 48 - wLeft; x <= 48; x++) c.setPixel(x, y, 251, 191, 36);
    }
    c.fillCircle(17, 17, 3, 220, 38, 38);
    c.fillCircle(32, 15, 3.5, 220, 38, 38);
    c.fillCircle(47, 17, 3, 220, 38, 38);
  } else {
    c.fillRoundedRect(12, 8, 40, 34, 8, 220, 38, 38);
    for (let y = 38; y < 56; y++) {
      const shrink = Math.floor(((y - 38) / 18) * 20);
      c.fillRoundedRect(12 + shrink, y, 40 - shrink * 2, 1, 0, 220, 38, 38);
    }
    c.fillCircle(32, 29, 12, 24, 24, 28);
    for (let i = 0; i < 6; i++) c.fillCircle(26 + i, 29 + i, 2, 52, 211, 153);
    for (let i = 0; i < 10; i++) c.fillCircle(31 + i, 34 - i, 2, 52, 211, 153);
  }

  const pngBytes = encodeRgbaPng(c.size, c.size, c.data);
  let binary = '';
  for (let i = 0; i < pngBytes.length; i++) {
    binary += String.fromCharCode(pngBytes[i]);
  }
  return `data:image/png;base64,${btoa(binary)}`;
}
