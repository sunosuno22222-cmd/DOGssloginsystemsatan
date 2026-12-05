import zlib from 'node:zlib';
import type { Guild, GuildEmoji } from 'discord.js';

export type CustomEmojiKey = 'caderno' | 'botao' | 'vip' | 'selo';

const EMOJI_NAMES: Record<CustomEmojiKey, string> = {
  caderno: 's4tan_caderno',
  botao: 's4tan_botao',
  vip: 's4tan_vip',
  selo: 's4tan_selo',
};

function crc32(buf: Buffer): number {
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

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodeRgbaPng(width: number, height: number, pixels: Uint8Array): Buffer {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter None
    pixels.subarray(y * width * 4, (y + 1) * width * 4).forEach((val, idx) => {
      raw[rowStart + 1 + idx] = val;
    });
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw, { level: 9 });
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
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
  const fillCircle = (cx: number, cy: number, rad: number, r: number, g: number, b: number, a = 255) => {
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

function buildEmojiPng(kind: CustomEmojiKey): Buffer {
  const c = createCanvas(64);
  if (kind === 'caderno') {
    // Dark obsidian notebook with crimson spine & gold ruled lines
    c.fillRoundedRect(10, 6, 44, 52, 6, 24, 24, 28);
    c.fillRoundedRect(12, 8, 40, 48, 5, 34, 34, 42);
    c.fillRoundedRect(12, 8, 9, 48, 4, 220, 38, 38); // crimson spine
    // Spiral rings
    for (const ry of [14, 24, 34, 44, 52]) {
      c.fillRoundedRect(7, ry - 2, 8, 4, 2, 228, 228, 231);
    }
    // Ruled lines on notebook cover/page
    c.fillRoundedRect(26, 16, 20, 4, 2, 244, 244, 245);
    c.fillRoundedRect(26, 25, 18, 3, 1, 161, 161, 170);
    c.fillRoundedRect(26, 33, 20, 3, 1, 161, 161, 170);
    c.fillRoundedRect(26, 41, 14, 3, 1, 220, 38, 38);
  } else if (kind === 'botao') {
    // Glowing crimson access button / badge
    c.fillRoundedRect(4, 14, 56, 36, 12, 127, 29, 29);
    c.fillRoundedRect(6, 16, 52, 32, 10, 220, 38, 38);
    c.fillRoundedRect(8, 18, 48, 14, 8, 239, 68, 68);
    // Keyhole / center lock emblem
    c.fillCircle(32, 30, 6, 255, 255, 255);
    c.fillRoundedRect(29, 32, 6, 10, 2, 255, 255, 255);
  } else if (kind === 'vip') {
    // Obsidian & gold VIP crown badge
    c.fillCircle(32, 32, 28, 24, 24, 28);
    c.fillCircle(32, 32, 25, 39, 39, 46);
    // Crown base
    c.fillRoundedRect(14, 38, 36, 8, 3, 245, 158, 11);
    // Crown spikes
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
    // Selo: Crimson shield with white check mark
    c.fillRoundedRect(12, 8, 40, 34, 8, 220, 38, 38);
    for (let y = 38; y < 56; y++) {
      const shrink = Math.floor(((y - 38) / 18) * 20);
      c.fillRoundedRect(12 + shrink, y, 40 - shrink * 2, 1, 0, 220, 38, 38);
    }
    c.fillCircle(32, 29, 12, 24, 24, 28);
    // Check mark
    for (let i = 0; i < 6; i++) c.fillCircle(26 + i, 29 + i, 2, 52, 211, 153);
    for (let i = 0; i < 10; i++) c.fillCircle(31 + i, 34 - i, 2, 52, 211, 153);
  }
  return encodeRgbaPng(c.size, c.size, c.data);
}

export interface GuildCustomEmojiSet {
  caderno: GuildEmoji | null;
  botao: GuildEmoji | null;
  vip: GuildEmoji | null;
  selo: GuildEmoji | null;
}

export async function ensureGuildCustomEmojis(guild: Guild): Promise<GuildCustomEmojiSet> {
  const existing = await guild.emojis.fetch().catch(() => guild.emojis.cache);
  const result: GuildCustomEmojiSet = {
    caderno: null,
    botao: null,
    vip: null,
    selo: null,
  };

  for (const key of Object.keys(EMOJI_NAMES) as CustomEmojiKey[]) {
    const targetName = EMOJI_NAMES[key];
    const found = existing.find((e) => e.name === targetName);
    if (found) {
      result[key] = found;
      continue;
    }
    try {
      const pngBuffer = buildEmojiPng(key);
      const created = await guild.emojis.create({
        attachment: pngBuffer,
        name: targetName,
        reason: 's4Tan login: emojis personalizados para painel de acesso',
      });
      result[key] = created;
    } catch {
      // Ignore if server emoji slots are full or permission is restricted
      result[key] = null;
    }
  }

  return result;
}

export function formatCustomEmoji(emoji: GuildEmoji | null, fallback = ''): string {
  if (!emoji) return fallback;
  return `<:${emoji.name}:${emoji.id}>`;
}
