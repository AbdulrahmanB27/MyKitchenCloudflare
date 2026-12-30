const pad = (n: number) => String(n).padStart(2, '0');

// The calendar day where the person is, as "2026-03-01". toISOString() gives the day in London instead,
// which is tomorrow for an evening in New York and yesterday for a night in Riyadh.
export const toLocalDateKey = (date: Date): string => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

// Counts calendar days, so it stays right when the clocks change
export const addDays = (date: Date, days: number): Date => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

// The Monday of the week that a day is in
export const getStartOfWeek = (date: Date): Date => addDays(date, -((date.getDay() + 6) % 7));
