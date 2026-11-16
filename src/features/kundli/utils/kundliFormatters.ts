// src/features/kundli/utils/kundliFormatters.ts

const MONTH_NAMES_EN = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const MONTH_NAMES_HI = [
  "जनवरी", "फ़रवरी", "मार्च", "अप्रैल", "मई", "जून",
  "जुलाई", "अगस्त", "सितंबर", "अक्टूबर", "नवंबर", "दिसंबर",
];

/**
 * Pure token-based date formatter for Vedic birth data entry.
 * Formats YYYY-MM-DD to "15 August 1995" (or Hindi "15 अगस्त 1995")
 * without using new Date() to avoid accidental UTC/local timezone shifts.
 */
export function formatDisplayDate(dateStr: string, isHi: boolean = false): string {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) return "";
  const [yearStr, monthStr, dayStr] = dateStr.trim().split("-");
  const day = parseInt(dayStr, 10);
  const monthIdx = parseInt(monthStr, 10) - 1;
  const year = parseInt(yearStr, 10);
  if (isNaN(day) || isNaN(monthIdx) || isNaN(year) || monthIdx < 0 || monthIdx > 11) {
    return dateStr;
  }
  const monthName = isHi ? MONTH_NAMES_HI[monthIdx] : MONTH_NAMES_EN[monthIdx];
  return `${day} ${monthName} ${year}`;
}

/**
 * Pure token-based time formatter for Vedic birth data entry.
 * Formats 24-hour time "HH:mm" or "HH:mm:ss" to 12-hour "hh:mm AM/PM" (e.g. "02:30 PM")
 * without using new Date() to avoid accidental timezone conversions.
 */
export function formatDisplayTime(timeStr: string): string {
  if (!timeStr) return "";
  const parts = timeStr.trim().split(":");
  if (parts.length < 2) return timeStr;
  const hours = parseInt(parts[0], 10);
  const minutes = parseInt(parts[1], 10);
  if (isNaN(hours) || isNaN(minutes) || hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    return timeStr;
  }
  const period = hours >= 12 ? "PM" : "AM";
  const h12 = hours % 12 === 0 ? 12 : hours % 12;
  const mStr = String(minutes).padStart(2, "0");
  const hStr = String(h12).padStart(2, "0");
  return `${hStr}:${mStr} ${period}`;
}

