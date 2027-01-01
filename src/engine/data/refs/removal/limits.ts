// Referring rows the removals of one write repair (API.md, Limits).
export const REPAIRS = 500;

// Referrers read at once: one past the cap, so a page shows when it is passed.
export const PAGE = REPAIRS + 1;
