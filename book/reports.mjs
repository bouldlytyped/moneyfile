import { revision } from "./store.mjs";

// All periods in a series share one book revision, even when explained separately.
export function reportSeries(db, metric, scope) {
  const book = db.prepare("SELECT book_id FROM book").get().book_id;
  const book_revision = revision(db);
  return {
    contract_version: 1,
    book_revision,
    currency: "USD",
    metric,
    scope,
    reference(periods) {
      const data = { book, revision: book_revision, metric, periods, scope };
      return "report_" + Buffer.from(JSON.stringify(data)).toString("base64url");
    },
  };
}

export function reportIdentity(db, metric, periods, scope) {
  const {reference,...metadata} = reportSeries(db,metric,scope);
  return {...metadata,explain_ref:reference(periods)};
}

export function safeAdd(a, b) {
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) throw new Error("Amount exceeds supported integer precision.");
  return sum;
}

export function pageWindow(total, flags) {
  const whole = (value, fallback) => {
    if (value == null) return fallback;
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
      throw new Error("Pagination requires whole numbers.");
    return Number(value);
  };
  const limit = whole(flags.limit, 100),
    offset = whole(flags.offset, 0);
  if (limit < 1 || limit > 1000) throw new Error("Choose a limit from 1 through 1000.");
  return { offset, limit, total, next_offset: offset + limit < total ? offset + limit : null };
}

export function page(rows, flags) {
  const page = pageWindow(rows.length, flags);
  return { rows: rows.slice(page.offset, page.offset + page.limit), page };
}

export function calendarMonth(month) {
  if (typeof month !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error("Use a calendar month in YYYY-MM format.");
  const start = month + "-01";
  const next = new Date(start + "T00:00:00Z");
  next.setUTCMonth(next.getUTCMonth() + 1);
  return {month, start, end:new Date(next.getTime() - 86400000).toISOString().slice(0,10)};
}
