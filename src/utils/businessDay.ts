/**
 * Computes the Indian Standard Time (IST / Asia/Kolkata, UTC+05:30) business date
 * (`YYYY-MM-DD`) using a midnight-to-midnight calendar day (12:00 AM to 11:59 PM IST),
 * independent of the device's local timezone.
 */
export function getBusinessDateIST(timestampOrDate: number | string | Date): string {
  const d = timestampOrDate instanceof Date ? timestampOrDate : new Date(timestampOrDate);
  if (Number.isNaN(d.getTime())) {
    return '';
  }

  // IST (Asia/Kolkata) is a fixed UTC+05:30 offset with no DST.
  const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
  const istDate = new Date(d.getTime() + IST_OFFSET_MS);

  const yyyy = istDate.getUTCFullYear();
  const mm = String(istDate.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(istDate.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}
