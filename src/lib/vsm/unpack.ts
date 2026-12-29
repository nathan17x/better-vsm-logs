import { promisify } from "node:util";
import { gunzip, inflateRaw } from "node:zlib";

const gunzipAsync = promisify(gunzip);
const inflateAsync = promisify(inflateRaw);

export const PACKED_RE = /\.(gz|zip)$/i;

/** The log's own name: "archive/x.log.gz" and "x.zip" are both "x.log". */
export function logName(file: string) {
  const base = file.slice(file.lastIndexOf("/") + 1);
  if (!PACKED_RE.test(base)) return base;
  const stem = base.replace(PACKED_RE, "");
  return /\.log$/i.test(stem) ? stem : `${stem}.log`;
}

/** Contents of a compressed log. In a zip, the first file `accept` allows. */
export async function unpack(file: string, data: Buffer, maxBytes: number, accept: (name: string) => boolean): Promise<Buffer> {
  try {
    if (/\.gz$/i.test(file)) return await gunzipAsync(data, { maxOutputLength: maxBytes });
    const { method, body } = zipEntry(data, accept);
    if (method === 0) return body;
    if (method === 8) return await inflateAsync(body, { maxOutputLength: maxBytes });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") {
      throw new Error(`This log is over ${Math.round(maxBytes / 1024 / 1024)} MB uncompressed, too large to open`);
    }
    throw new Error("Can't unpack this file: it's damaged, or not a zip or gzip the app can read");
  }
  throw new Error("This zip uses a compression method the app can't read");
}

/** Just enough zip: find the central directory at the end, then the entry it points to. */
function zipEntry(b: Buffer, accept: (name: string) => boolean) {
  const end = b.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error("no zip directory");
  let at = b.readUInt32LE(end + 16);
  for (let n = b.readUInt16LE(end + 10); n > 0; n--) {
    if (b.readUInt32LE(at) !== 0x02014b50) throw new Error("bad zip directory");
    const nameLength = b.readUInt16LE(at + 28);
    const name = b.toString("utf8", at + 46, at + 46 + nameLength);
    if (accept(logName(name.replaceAll("\\", "/")))) {
      const local = b.readUInt32LE(at + 42);
      const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
      return { method: b.readUInt16LE(at + 10), body: b.subarray(start, start + b.readUInt32LE(at + 20)) };
    }
    at += 46 + nameLength + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
  }
  throw new Error("no log in zip");
}
