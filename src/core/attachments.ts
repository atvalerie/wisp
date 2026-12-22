import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, sep } from "node:path";
import { type Image, MAX_IMAGE_BYTES } from "../protocol.ts";
import { imageSize } from "./image.ts";
import { WispError } from "./session.ts";

/** The most pictures one prompt may carry. */
export const MAX_PROMPT_IMAGES = 8;

const EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

/** The type the bytes say they are, from their first bytes. Undefined for anything else. */
export function sniff(b: Uint8Array): string | undefined {
  const starts = (at: number, text: string) =>
    b.length >= at + text.length && [...text].every((c, i) => b[at + i] === c.charCodeAt(0));
  if (b[0] === 0x89 && starts(1, "PNG")) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (starts(0, "GIF8")) return "image/gif";
  if (starts(0, "RIFF") && starts(8, "WEBP")) return "image/webp";
  return undefined;
}

/**
 * Stores a prompt's pictures in the session's blob folder and names them for the log. Only a
 * client on this machine may send a path.
 */
export function savePromptImages(input: unknown, blobs: string, local: boolean): Image[] | undefined {
  if (input === undefined) return undefined;
  if (!Array.isArray(input)) throw new WispError("bad_request", "images must be a list");
  if (input.length > MAX_PROMPT_IMAGES) {
    throw new WispError("too_large", `a prompt may carry at most ${MAX_PROMPT_IMAGES} images`);
  }
  const read = input.map((image) => bytesOf(image, local));
  mkdirSync(blobs, { recursive: true, mode: 0o700 });
  return read.map(({ bytes, mime }) => {
    const path = join(blobs, `prompt-${crypto.randomUUID().slice(0, 12)}.${EXTENSIONS[mime]}`);
    writeFileSync(path, bytes, { mode: 0o600 });
    return { path, mime, ...imageSize(bytes) };
  });
}

function bytesOf(image: unknown, local: boolean): { bytes: Uint8Array; mime: string } {
  if (typeof image !== "object" || image === null) {
    throw new WispError("bad_request", "an image is { mime, data } or { path }");
  }
  if ("path" in image) {
    if (!local) {
      throw new WispError("local_only", "a path names a file on the core's machine: send the image's bytes instead");
    }
    const path = (image as { path: unknown }).path;
    if (typeof path !== "string" || !isAbsolute(path)) {
      throw new WispError("bad_request", "an image path must be absolute");
    }
    let size: number;
    try {
      size = statSync(path).size;
    } catch {
      throw new WispError("bad_request", `cannot read ${path}`);
    }
    if (size > MAX_IMAGE_BYTES) {
      throw new WispError("too_large", `an image may be at most ${MAX_IMAGE_BYTES} bytes, ${path} has ${size}`);
    }
    const bytes = readFileSync(path);
    const mime = sniff(bytes);
    if (!mime) throw new WispError("bad_request", `${path} is not a PNG, JPEG, GIF or WebP image`);
    return { bytes, mime };
  }
  const { mime, data } = image as { mime?: unknown; data?: unknown };
  if (typeof mime !== "string" || !Object.hasOwn(EXTENSIONS, mime)) {
    throw new WispError("bad_request", "an image's mime must be image/png, image/jpeg, image/gif or image/webp");
  }
  if (typeof data !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
    throw new WispError("bad_request", "an image's data must be base64");
  }
  if ((data.length * 3) / 4 > MAX_IMAGE_BYTES + 3) {
    throw new WispError("too_large", `an image may be at most ${MAX_IMAGE_BYTES} bytes`);
  }
  const bytes = Buffer.from(data, "base64");
  if (bytes.length > MAX_IMAGE_BYTES) {
    throw new WispError("too_large", `an image may be at most ${MAX_IMAGE_BYTES} bytes`);
  }
  if (sniff(bytes) !== mime) throw new WispError("bad_request", `the image's bytes are not ${mime}`);
  return { bytes, mime };
}

/** The bytes of a picture stored in the session's blob folder, in base64. Nothing outside it. */
export function readStoredImage(blobs: string, path: unknown): { type: "image"; mime: string; data: string } {
  if (typeof path !== "string") throw new WispError("bad_request", "read_image needs a path");
  let real: string;
  let root: string;
  try {
    root = realpathSync(blobs);
    real = realpathSync(path);
  } catch {
    throw new WispError("bad_request", "no such image in this session");
  }
  if (!real.startsWith(root + sep)) throw new WispError("bad_request", "no such image in this session");
  if (statSync(real).size > MAX_IMAGE_BYTES) {
    throw new WispError("too_large", `an image may be at most ${MAX_IMAGE_BYTES} bytes`);
  }
  const bytes = readFileSync(real);
  const mime = sniff(bytes);
  if (!mime) throw new WispError("bad_request", "no such image in this session");
  return { type: "image", mime, data: bytes.toString("base64") };
}
