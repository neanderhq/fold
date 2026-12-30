import { createHash } from "node:crypto";
import { HttpError } from "./http";

// The browser redraws every picture, cuts it down and sends it as base64: a photo as JPEG, a logo as PNG.
const kinds = {
  photo: { type: "image/jpeg", start: Buffer.from([0xff, 0xd8, 0xff]) },
  logo: { type: "image/png", start: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
};
type Kind = keyof typeof kinds;
const limit = 128 * 1024;

export function readPicture(value: unknown, kind: Kind) {
  const { start } = kinds[kind];
  const picture = typeof value === "string" && /^[A-Za-z0-9+/]+={0,2}$/.test(value) ? Buffer.from(value, "base64") : null;
  if (!picture?.subarray(0, start.length).equals(start)) throw new HttpError(400, "This file couldn’t be opened as a picture. Try a PNG or JPEG file.");
  if (picture.length > limit) throw new HttpError(400, "This picture has too much detail. Choose a simpler one.");
  return picture.toString("base64");
}

/** The address changes with the picture, so no page keeps the old one. */
export const pictureAddress = (path: string, picture: string | null) => picture && `${path}?v=${createHash("sha256").update(picture).digest("hex").slice(0, 16)}`;

export function pictureResponse(picture: string | null | undefined, kind: Kind) {
  if (!picture) throw new HttpError(404, "No picture yet.");
  return new Response(Buffer.from(picture, "base64"), { headers: {
    "Content-Type": kinds[kind].type, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=31536000, immutable",
  } });
}
