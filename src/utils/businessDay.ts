/**
 * Computes the Indian Standard Time (IST, UTC+05:30) business date (YYYY-MM-DD)
 * for customer registrations with a 12:00 PM cutoff (independent of device local timezone):
 * - Before 12:00 PM IST on a given day: business date = the previous calendar day.
 * - 12:00 PM IST or later on a given day: business date = that same calendar day.
 */
export function getBusinessDateIST(timestampOrDate: number | string | Date): string {
  const d = timestampOrDate instanceof Date ? timestampOrDate : new Date(timestampOrDate);
  if (Number.isNaN(d.getTime())) {
    return '';
  }

  // IST offset is +5 hours 30 minutes in milliseconds (no DST)
  const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
  const istTimeMs = d.getTime() + IST_OFFSET_MS;
  const istDate = new Date(istTimeMs);

  const hours = istDate.getUTCHours();
  const targetIstDate =
    hours < 12
      ? new Date(istTimeMs - 24 * 60 * 60 * 1000) // Before 12:00 PM IST belongs to previous calendar day
      : istDate;                                   // 12:00 PM IST or later belongs to the same calendar day

  const yyyy = targetIstDate.getUTCFullYear();
  const mm = String(targetIstDate.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(targetIstDate.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}
