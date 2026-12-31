/** The day and hour a phrase means, whatever zone this machine is in. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { parseNaturalTime } from "../src/utils/dates.js";

const MACHINES = ["UTC", "America/New_York", "Australia/Lord_Howe"];
const ZONES = ["Pacific/Kiritimati", "Pacific/Pago_Pago", "America/New_York", "Asia/Kolkata", "Europe/London"];
const HOUR = 3_600_000;

const before = process.env.TZ;
afterEach(() => {
  vi.useRealTimers();
  if (before === undefined) delete process.env.TZ;
  else process.env.TZ = before;
});

describe.each(MACHINES)("on a machine in %s", (machine) => {
  it("reads days and hours in the target zone, every 5 hours of a year", () => {
    process.env.TZ = machine;
    vi.useFakeTimers();
    for (let now = Date.UTC(2026, 0, 1); now < Date.UTC(2027, 0, 1); now += 5 * HOUR) {
      vi.setSystemTime(now);
      const zone = ZONES[(now / (5 * HOUR)) % ZONES.length | 0]!;
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(now);
      const plus = (days: number) => new Date(Date.parse(today) + days * 24 * HOUR).toISOString().slice(0, 10);
      const parse = (input: string) => parseNaturalTime(input, "default", zone);
      const at = `${zone} at ${new Date(now).toISOString()}`;
      expect(parse("tomorrow 9am"), at).toBe(`${plus(1)}T09:00:00+default`);
      expect(parse("in 2 days at 3pm"), at).toBe(`${plus(2)}T15:00:00+default`);
      expect(parse(`${plus(1)} 02:30`), at).toBe(`${plus(1)}T02:30:00+default`);
      expect(parse("in 2 hours"), at).toBe(new Date(now + 2 * HOUR).toISOString());
      expect(() => parse(`${plus(-1)} 23:59`), at).toThrow(/future/);
    }
  });
});
