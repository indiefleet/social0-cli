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

export function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    if (process.stdin.isTTY) {
      resolve("");
      return;
    }
    const chunks: Buffer[] = [];
    process.stdin.on("data", (chunk: Buffer) => chunks.push(chunk));
    process.stdin.on("end", () => resolve(Buffer.concat(chunks).toString("utf8").trim()));
    process.stdin.on("error", reject);
  });
}

/** `name:` in front matter as a list: one item per line, `[a, b]`, or `a, b`. */
function frontMatterList(frontMatter: string, name: string): string[] | undefined {
  const clean = (item: string) =>
    item.replace(/(^|\s)#.*$/, "").trim().replace(/^(["'])(.*)\1$/, "$2").trim();
  const block = new RegExp(`^${name}:[ \\t]*(?:#.*)?\\n((?:[ \\t]*-.*(?:\\n|$))+)`, "m").exec(frontMatter);
  const inline = new RegExp(`^${name}:[ \\t]*(\\S.*)$`, "m").exec(frontMatter);
  const items = block
    ? block[1].split("\n").map((line) => clean(line.replace(/^\s*-/, "")))
    : (inline ? clean(inline[1]).replace(/^\[|\]$/g, "").split(",") : []).map(clean);
  const present = items.filter(Boolean);
  return present.length > 0 ? present : undefined;
}

export function parseMarkdownFrontMatter(content: string): {
  content: string;
  platforms?: string[];
  schedule?: string;
  media?: string[];
} {
  // Windows editors start files with a byte order mark; left in, the front
  // matter was not recognised and got published as the post.
  const text = content.replace(/^\ufeff/, "").replace(/\r\n/g, "\n");
  const match = text.match(/^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n([\s\S]*))?$/);
  if (!match) return { content: text.trim() };

  const frontMatter = match[1];
  const body = (match[2] ?? "").trim();
  const result: ReturnType<typeof parseMarkdownFrontMatter> = { content: body };

  const platforms = frontMatterList(frontMatter, "platforms");
  if (platforms) result.platforms = platforms;
  const media = frontMatterList(frontMatter, "media");
  if (media) result.media = media;

  const schedule = /^schedule:[ \t]*(\S.*)$/m.exec(frontMatter)?.[1].trim().replace(/^(["'])(.*)\1$/, "$2");
  if (schedule) result.schedule = schedule;

  return result;
}

export function readFileContent(path: string): string {
  return readFileSync(path, "utf8");
}

export function getFilename(path: string): string {
  return basename(path);
}
