/**
 * Natural-language schedule parser.
 *
 * Strategy (once-and-for-all):
 * - Explicit ISO / wall-clock strings → deterministic path (preserve Z/offsets)
 * - Everything else → chrono-node, but ONLY if it consumes the whole input
 *   (partial matches like "Aug 32 2026 9am" → "9am" are rejected)
 * - Slash dates refused (MM/DD vs DD/MM is locale-ambiguous)
 * - Always reject past times
 *
 * Competitors (Postiz / Postbridge) require ISO only; we keep NL as a UX feature
 * but refuse to guess when the phrase is ambiguous.
 */
import * as chrono from "chrono-node";

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function assertFuture(date: Date, input: string, now = new Date()): void {
  if (date.getTime() <= now.getTime()) {
    throw new Error(`Scheduled time must be in the future: "${input}"`);
  }
}

function parseFail(input: string): never {
  throw new Error(`Unable to parse time: "${input}"\n${formatScheduleHelp()}`);
}

function buildCalendarDate(
  year: number,
  month: number,
  day: number,
  hours: number,
  minutes: number,
  input: string,
): Date {
  if (minutes > 59 || hours > 23 || hours < 0 || minutes < 0) {
    throw new Error(`Invalid clock time in: "${input}"`);
  }
  const target = new Date(year, month, day, hours, minutes, 0, 0);
  if (
    target.getFullYear() !== year ||
    target.getMonth() !== month ||
    target.getDate() !== day
  ) {
    throw new Error(`Invalid calendar date in: "${input}"`);
  }
  return target;
}

/**
 * Strict ISO / `YYYY-MM-DD[ HH:mm]`, no chrono guessing.
 *
 * `wall` is the time as written: read back from a local Date, an hour this
 * machine's clock change skips came out one hour later.
 */
function parseExplicitIso(
  raw: string,
  trimmed: string,
): { date: Date; instant?: boolean; wall: string } | null {
  const at = (y: string, m: string, d: string, h = "09", min = "00", sec = "00") => ({
    date: buildCalendarDate(Number(y), Number(m) - 1, Number(d), Number(h), Number(min), raw),
    wall: `${y}-${m}-${d}T${h.padStart(2, "0")}:${min}:${sec}`,
  });

  // Date-only → that day at 9:00
  const day = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (day) return at(day[1], day[2], day[3]);

  // YYYY-MM-DD HH:mm[:ss]
  const space = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (space) return at(space[1], space[2], space[3], space[4], space[5], space[6]);

  // Full ISO with T (optional Z / offset / +default)
  const isoT = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})t(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(z|[+-]\d{2}:?\d{2}|\+default)?$/i,
  );
  if (!isoT) return null;
  const wall = at(isoT[1], isoT[2], isoT[3], isoT[4], isoT[5], isoT[6]);
  if (!isoT[7]) return wall;
  if (isoT[7] === "+default") return { ...wall, wall: `${wall.wall}+default` };
  // With Z or an offset it is that instant, whatever this machine's zone is.
  return { date: new Date(raw), instant: true, wall: raw };
}

/**
 * chrono must consume the entire phrase. Partial hits are the silent-wrong-date class
 * (e.g. "Aug 32 2026 9am" matching only "9am").
 */
function parseWithChrono(raw: string, trimmed: string, now: Date | chrono.ParsingReference): { date: Date; exact: boolean; offset: number | undefined; wall: string } {
  const results = chrono.parse(trimmed, now, { forwardDate: true });
  if (results.length === 0) parseFail(raw);

  const hit = results[0]!;
  if (hit.index !== 0) parseFail(raw);

  const consumed = hit.text.trim();
  const remainder = trimmed.slice(consumed.length).replace(/^[,\s]+/, "").trim();
  if (remainder.length > 0) parseFail(raw);

  // If chrono only matched a time fragment inside a longer garbage string, index/remainder
  // already catch it. Still validate the Date components when year/month/day were implied.
  // chrono is certain of the offset for "in 2 hours" and "9am EST": those are
  // instants, not a wall clock to be read again in the configured timezone.
  // `wall` from the parts, not from the Date: "in 2 days at 3pm" across this
  // machine's clock change came back as 4pm.
  const part = (name: "year" | "month" | "day" | "hour" | "minute" | "second") => pad2(hit.start.get(name) ?? 0);
  return {
    date: hit.start.date(),
    exact: hit.start.isCertain("timezoneOffset"),
    offset: hit.start.get("timezoneOffset") ?? undefined,
    wall: `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}:${part("second")}`,
  };
}

/** The clock on the wall in `zone` right now, as this machine's local fields. */
function wallClockNow(zone: string | undefined): Date {
  const now = new Date();
  if (!zone) return now;
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    }).formatToParts(now);
    const field = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    return new Date(field("year"), field("month") - 1, field("day"), field("hour"), field("minute"), field("second"));
  } catch {
    return now; // Not a zone this machine knows: the API answers for it.
  }
}

/**
 * `timezone` is what the API is told ("default" or an IANA name); `zone` is the
 * IANA zone behind it. "tomorrow" and "today 8pm" are days there, not on this
 * machine: from a server on UTC they used to land a day off in the evening.
 */
export function parseNaturalTime(
  input: string,
  timezone = "default",
  zone: string | undefined = timezone === "default" ? undefined : timezone,
): string {
  const raw = input.trim();
  if (!raw) parseFail(input);
  const trimmed = raw.toLowerCase();

  // Locale-ambiguous — force ISO or month name (same stance as refusing to guess)
  if (/\d{1,2}\/\d{1,2}(\/\d{2,4})?|(?<!\d)\d{1,2}([.-])\d{1,2}\2\d{2,4}/.test(trimmed)) {
    throw new Error(
      `Ambiguous date format: "${input}". Use ISO (2026-08-10 09:00) or a month name (Aug 10 2026 9am).\n${formatScheduleHelp()}`,
    );
  }

  if (trimmed === "now") {
    return new Date().toISOString();
  }

  const explicit = parseExplicitIso(raw, trimmed);
  if (explicit) {
    assertFuture(explicit.date, input, explicit.instant ? undefined : wallClockNow(zone));
    const floating = !explicit.instant && timezone === "default" && !explicit.wall.endsWith("+default");
    return floating ? `${explicit.wall}+default` : explicit.wall;
  }

  let exact = parseWithChrono(raw, trimmed, new Date());
  if (exact.exact) {
    // "tomorrow 9am PST" is a day in PST, not on this machine.
    exact = parseWithChrono(raw, trimmed, { instant: new Date(), timezone: exact.offset });
    assertFuture(exact.date, input);
    return exact.date.toISOString();
  }
  const now = wallClockNow(zone);
  const { date, wall } = parseWithChrono(raw, trimmed, now);
  assertFuture(date, input, now);
  return timezone === "default" ? `${wall}+default` : wall;
}

export function formatScheduleHelp(): string {
  return [
    "Examples:",
    "  today 8pm",
    "  tomorrow",
    "  tomorrow 9am",
    "  monday 9am",
    "  next monday 9am",
    "  next week",
    "  noon",
    "  Aug 8 2026 9:00am",
    "  August 8th 2026 9am",
    "  in 2 hours",
    "  in 1 week",
    "  in 2 days at 3pm",
    "  2026-08-10 14:00",
    "  2026-08-10T14:00:00Z",
  ].join("\n");
}
