/**
 * Web mode: dates on the pages, relative with the exact value on hover.
 */
import { describe, expect, it, vi } from "vitest";
import { APP_JS } from "../../src/web/assets.js";
import { formatDate, relativeTime } from "../../src/web/html.js";
import { LOCALES, th, withLocale, type Locale } from "../../src/web/i18n/index.js";

const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);
const S = 1000;
const MIN = 60 * S;
const H = 60 * MIN;
const DAY = 24 * H;

/** [time before now, expected English text without "ago"] on both sides of every threshold. */
const STEPS: [number, string][] = [
  [45 * S, "1 minute"],
  [89 * S, "1 minute"],
  [90 * S, "2 minutes"],
  [59 * MIN + 29 * S, "59 minutes"],
  [59 * MIN + 30 * S, "1 hour"],
  [23 * H + 29 * MIN, "23 hours"],
  [23 * H + 30 * MIN, "1 day"],
  [6 * DAY + 11 * H, "6 days"],
  [6 * DAY + 12 * H, "1 week"],
  [11 * DAY, "2 weeks"],
  [21 * DAY, "3 weeks"],
  [29 * DAY, "4 weeks"],
  [30 * DAY, "1 month"],
  [349 * DAY, "11 months"],
  [350 * DAY, "11 months"],
  [351 * DAY, "1 year"],
  [800 * DAY, "2 years"],
];

describe("relative dates", () => {
  it("picks the unit and rounds, in the past and in the future", () => {
    for (const [span, text] of STEPS) {
      expect(relativeTime(NOW - span, NOW), `${span} ms ago`).toBe(`${text} ago`);
      expect(relativeTime(NOW + span, NOW), `in ${span} ms`).toBe(`in ${text}`);
    }
  });

  it("says now for less than 45 seconds either way", () => {
    for (const span of [0, 1 * S, 44 * S, -44 * S]) expect(relativeTime(NOW - span, NOW)).toBe("now");
  });

  it("writes it in the language of the page", () => {
    const three = (lang: Locale) => withLocale(lang, () => relativeTime(NOW - 21 * DAY, NOW));
    expect(LOCALES.map((l) => [l, three(l)])).toEqual(
      expect.arrayContaining([
        ["en", "3 weeks ago"],
        ["de", "vor 3 Wochen"],
        ["es", "hace 3 semanas"],
        ["fr", "il y a 3 semaines"],
        ["it", "3 settimane fa"],
        ["zh", "3周前"],
      ]),
    );
    expect(withLocale("de", () => relativeTime(NOW + 7 * DAY, NOW))).toBe("in 1 Woche");
    expect(withLocale("it", () => relativeTime(NOW, NOW))).toBe("ora");
  });

  it("keeps the exact date and time in datetime and title", () => {
    expect(formatDate(Date.UTC(2026, 10, 10, 8, 34, 56), NOW).value).toBe(
      '<time class="date" datetime="2026-11-10T08:34:56.000Z" title="2026-11-10 08:34 UTC" tabindex="0">3 weeks ago</time>',
    );
  });

  it("takes the current time from Date.now() when none is given", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(NOW);
    try {
      expect(formatDate(NOW - 2 * H).value).toContain(">2 hours ago</time>");
    } finally {
      clock.mockRestore();
    }
  });

  it("keeps the translated never for a missing date", () => {
    expect(formatDate(undefined, NOW).value).toBe('<span class="date">never</span>');
    expect(withLocale("de", () => formatDate(0, NOW).value)).toBe('<span class="date">nie</span>');
  });

  it("reads as a sentence around an invite's expiry in every language", () => {
    const text = (lang: Locale) => withLocale(lang, () => th("admin.invites.validUntil", { date: relativeTime(NOW + 5 * DAY, NOW) }).value);
    expect(LOCALES.map((l) => [l, text(l)])).toEqual(
      expect.arrayContaining([
        ["en", "expires in 5 days"],
        ["de", "läuft in 5 Tagen ab"],
        ["es", "caduca dentro de 5 días"],
        ["fr", "expire dans 5 jours"],
        ["it", "scade tra 5 giorni"],
        ["zh", "5天后过期"],
      ]),
    );
  });

  it("gives live rows added by the page script the same text", () => {
    const source = APP_JS.slice(APP_JS.indexOf("function ago(ms)"), APP_JS.indexOf("function stamp(ms)"));
    for (const lang of LOCALES) {
      const ago = new Function("document", "Date", `${source}; return ago;`)({ documentElement: { lang } }, { now: () => NOW }) as (ms: number) => string;
      for (const span of [0, 44 * S, ...STEPS.map(([s]) => s)]) {
        for (const ms of [NOW - span, NOW + span]) expect(ago(ms), `${lang} ${ms - NOW}`).toBe(withLocale(lang, () => relativeTime(ms, NOW)));
      }
    }
  });
});
