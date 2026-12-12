// Image validation + metadata stripping. Only JPEG and PNG are accepted.
import { Buffer } from "node:buffer";
export class InputError extends Error { constructor(public code: string, msg: string) { super(msg); } }

export interface CleanImage { dataUrl: string; bytes: number; mime: string }

/** Removes APPn (EXIF/GPS/XMP/ICC-adjacent), COM segments from a JPEG; keeps APP0(JFIF) and APP14(Adobe colour). */
export function stripJpegMetadata(buf: Buffer): Buffer {
  const out: Buffer[] = [buf.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) throw new InputError("bad_image", "Corrupt JPEG");
    const marker = buf[i + 1];
    if (marker === 0xda) { out.push(buf.subarray(i)); return Buffer.concat(out); }   // start of scan: copy the rest
    if (marker === 0xd9) { out.push(buf.subarray(i)); return Buffer.concat(out); }
    const len = buf.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > buf.length) throw new InputError("bad_image", "Corrupt JPEG");
    const isMeta = (marker >= 0xe1 && marker <= 0xef && marker !== 0xee) || marker === 0xfe;
    if (!isMeta) out.push(buf.subarray(i, i + 2 + len));
    i += 2 + len;
  }
  throw new InputError("bad_image", "Corrupt JPEG");
}

/** Drops textual/EXIF/time ancillary chunks from a PNG; keeps everything needed to render. */
export function stripPngMetadata(buf: Buffer): Buffer {
  const drop = new Set(["tEXt", "zTXt", "iTXt", "eXIf", "tIME"]);
  const out: Buffer[] = [buf.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= buf.length) {
    const len = buf.readUInt32BE(i); const type = buf.toString("latin1", i + 4, i + 8);
    if (i + 12 + len > buf.length) throw new InputError("bad_image", "Corrupt PNG");
    if (!drop.has(type)) out.push(buf.subarray(i, i + 12 + len));
    i += 12 + len;
  }
  return Buffer.concat(out);
}

export function cleanImage(input: string, maxBytes: number): CleanImage {
  const m = /^data:(image\/(?:jpeg|png));base64,(.*)$/s.exec(input);
  const b64 = m ? m[2] : input;
  if (!/^[A-Za-z0-9+/=\s]+$/.test(b64)) throw new InputError("bad_image", "Image is not valid base64");
  // cheap pre-check before allocating
  if (Math.floor(b64.length * 0.75) > maxBytes * 1.05) throw new InputError("image_too_large", "Image is too large");
  let buf: Buffer<ArrayBuffer> = Buffer.from(b64, "base64") as Buffer<ArrayBuffer>;
  if (buf.length > maxBytes) throw new InputError("image_too_large", "Image is too large");
  let mime: string;
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) { mime = "image/jpeg"; buf = stripJpegMetadata(buf) as Buffer<ArrayBuffer>; }
  else if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) { mime = "image/png"; buf = stripPngMetadata(buf) as Buffer<ArrayBuffer>; }
  else throw new InputError("bad_image", "Only JPEG and PNG images are supported");
  if (m && m[1] !== mime) throw new InputError("bad_image", "Image type does not match its contents");
  return { dataUrl: `data:${mime};base64,${buf.toString("base64")}`, bytes: buf.length, mime };
}
