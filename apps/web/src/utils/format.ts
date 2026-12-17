const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatCompactLocalTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }

  const now = new Date();
  const hh = pad2(date.getHours());
  const mm = pad2(date.getMinutes());

  const isSameLocalDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (isSameLocalDay) {
    return `Today, ${hh}:${mm}`;
  }

  const monthShort = SHORT_MONTHS[date.getMonth()] ?? 'Jan';
  const day = date.getDate();
  return `${monthShort} ${day}, ${hh}:${mm}`;
}
