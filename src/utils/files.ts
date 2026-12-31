import YAML from "yaml";
import { readFileSync } from "node:fs";
import { extname, basename } from "node:path";

const MIME_MAP: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
};

export function guessMimeType(filename: string): string {
  const ext = extname(filename).toLowerCase();
  return MIME_MAP[ext] ?? "application/octet-stream";
}

/**
 * The type the contents say. The API checks the bytes against the declared
 * type after the upload, so a WebP saved as photo.jpg was uploaded and then
 * refused. An MP4 and a MOV start alike: those keep the name's type.
 */
export function detectMimeType(buffer: Buffer, filename: string): string {
  const named = guessMimeType(filename);
  const ascii = (start: number, end: number) => buffer.toString("latin1", start, end);
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (ascii(0, 4) === "\x89PNG") return "image/png";
  if (ascii(0, 4) === "GIF8") return "image/gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (ascii(0, 4) === "\x1a\x45\xdf\xa3") return "video/webm";
  // "ftyp" is also how HEIC and AVIF photos start.
  if (ascii(4, 8) === "ftyp" && !/^(hei|hev|mif|msf|avi)/.test(ascii(8, 12))) {
    if (named.startsWith("video/") && named !== "video/webm") return named;
    return ascii(8, 12) === "qt  " ? "video/quicktime" : "video/mp4";
  }
  throw new Error(
    `${filename} is not an image or video Social0 accepts, whatever its name says. Supported: jpg, png, gif, webp, mp4, mov, webm (HEIC and AVIF photos need converting first).`,
  );
}

/**
 * A text file or pipe as text. PowerShell's `>` and Notepad's "Unicode" write UTF-16. Any other
 * encoding is refused: read as UTF-8 it went out with its letters replaced.
 */
export function decodeText(bytes: Uint8Array, source: string): string {
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : undefined;
  try {
    return new TextDecoder(utf16 ?? "utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`${source} is not UTF-8 text. Save it as UTF-8 and try again. Nothing was sent.`);
  }
}

/** Piped text. With `giveUpMs`, a pipe that stays open without sending anything counts as empty. */
export function readStdin(giveUpMs?: number): Promise<string> {
  return new Promise((resolve, reject) => {
    if (process.stdin.isTTY || process.stdin.readableEnded) {
      resolve("");
      return;
    }
    const chunks: Buffer[] = [];
    const timer = giveUpMs === undefined ? undefined : setTimeout(() => resolve(""), giveUpMs);
    process.stdin.on("data", (chunk: Buffer) => {
      clearTimeout(timer);
      chunks.push(chunk);
    });
    process.stdin.on("end", () => clearTimeout(timer));
    process.stdin.on("end", () => {
      try {
        resolve(decodeText(Buffer.concat(chunks), "The piped text").trim());
      } catch (err) {
        reject(err);
      }
    });
    process.stdin.on("error", reject);
  });
}

/** A front matter value as a list: a YAML list, or `a, b`. */
function frontMatterList(value: unknown): string[] | undefined {
  const items = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : value == null ? [] : [value];
  const present = items.map((item) => String(item ?? "").trim()).filter(Boolean);
  return present.length > 0 ? present : undefined;
}

export function parseMarkdownFrontMatter(content: string): {
  content: string;
  platforms?: string[];
  schedule?: string;
  timezone?: string;
  media?: string[];
  metadata?: Record<string, unknown>;
  platform_options?: Record<string, unknown>;
} {
  // Windows editors start files with a byte order mark, others leave a blank line
  // (\s covers both); left in, the front matter was published as the post.
  const text = content.replace(/^\s+/, "").replace(/\r\n/g, "\n");
  const match = text.match(/^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n([\s\S]*))?$/);
  if (!match) return { content: text.trim() };

  let parsed: unknown;
  try {
    parsed = YAML.parse(match[1]);
  } catch (err) {
    throw new Error(`The front matter is not valid YAML: ${(err as Error).message.split("\n")[0]}\nPut quotes around a value that contains ": " or starts with a special character.`);
  }
  // Text between two rules, not front matter.
  const blank = match[1].split("\n").every((line) => !line.trim());
  if (!blank && (!parsed || typeof parsed !== "object" || Array.isArray(parsed))) return { content: text.trim() };
  const fields = Object.fromEntries(
    Object.entries((parsed ?? {}) as Record<string, unknown>).map(([name, value]) => [name.toLowerCase(), value]),
  );

  const result: ReturnType<typeof parseMarkdownFrontMatter> = { content: (match[2] ?? "").trim() };
  // `platform`, `media_ids` and `scheduled_at` are what other commands and the API call them.
  // Dropping one sent the post at once, or without its image.
  const platforms = frontMatterList(fields.platforms ?? fields.platform);
  if (platforms) result.platforms = platforms;
  const media = frontMatterList(fields.media ?? fields.media_ids);
  if (media) result.media = media;
  for (const name of ["metadata", "platform_options"] as const) {
    if (fields[name] && typeof fields[name] === "object") result[name] = fields[name] as Record<string, unknown>;
  }

  const known = ["schedule", "scheduled_at", "scheduledat"];
  const unread = Object.keys(fields).find((name) => !known.includes(name) && /sched|^publish[_ ]?(at|on)$|^time$|^when$/.test(name));
  if (unread) throw new Error(`\`${unread}:\` in the front matter is not read. Use \`schedule:\` for when to publish, or remove the line.`);
  if (fields.draft === true || String(fields.status).toLowerCase() === "draft") {
    throw new Error("The front matter says this is a draft. Remove that line to publish it, or save it in Social0 with `social0 post create`.");
  }
  if ("tz" in fields) throw new Error("`tz:` in the front matter is not read. Use `timezone:`, or remove the line.");
  const timeField = known.find((name) => name in fields);
  if (timeField) {
    const schedule = fields.schedule ?? fields.scheduled_at ?? fields.scheduledat;
    // Without this the post went out at once.
    if (schedule == null || !String(schedule).trim()) throw new Error(`\`${timeField}:\` in the front matter is empty. Give a time, or remove the line to publish now.`);
    result.schedule = String(schedule).trim();
  }
  if (typeof fields.timezone === "string" && fields.timezone.trim()) result.timezone = fields.timezone.trim();

  return result;
}

/** Text from a pipe to post as it is. Front matter in it was published as part of the post, and its schedule ignored. */
export async function readPipedPost(giveUpMs?: number): Promise<string> {
  const text = await readStdin(giveUpMs);
  if (parseMarkdownFrontMatter(text).content !== text.replace(/\r\n/g, "\n")) {
    throw new Error("The piped text starts with front matter, which is only read from a file: social0 publish <file.md>. Nothing was sent.");
  }
  return text;
}

export function readFileContent(path: string): string {
  return decodeText(readFileSync(path), path);
}

export function getFilename(path: string): string {
  return basename(path);
}
