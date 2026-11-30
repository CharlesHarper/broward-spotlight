/** Emails to business owners go out only during normal hours: 9 am to 7 pm Eastern. */
export function inSendingHours(now = new Date(), start = 9, end = 19) {
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hour12: false }).format(now)) % 24;
  return hour >= start && hour < end;
}
