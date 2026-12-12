// Currency helpers — all amounts stored in paise (integer)

export const paiseToRupees = (paise: number): number => paise / 100;

export const rupeesToPaise = (rupees: number): number => Math.round(rupees * 100);

export const formatCurrency = (paise: number): string => {
  const rupees = paise / 100;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(rupees);
};

export const formatNumber = (n: number): string =>
  new Intl.NumberFormat('en-IN').format(n);

export const formatPercent = (n: number, decimals = 1): string =>
  `${n.toFixed(decimals)}%`;

// Date helpers
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc.js';
import timezone from 'dayjs/plugin/timezone.js';

dayjs.extend(utc);
dayjs.extend(timezone);

export const TZ = 'Asia/Kolkata';

export const now = () => dayjs().tz(TZ);

export const today = () => dayjs().tz(TZ).format('YYYY-MM-DD');

export const formatDate = (date: string | Date | undefined | null) => {
  if (!date) return '—';
  const d = dayjs(date);
  return d.isValid() ? d.tz(TZ).format('DD MMM YYYY') : '—';
};

export const formatDateTime = (date: string | Date | undefined | null) => {
  if (!date) return '—';
  const d = dayjs(date);
  return d.isValid() ? d.tz(TZ).format('DD MMM YYYY, hh:mm A') : '—';
};

export const startOfDay = (date: string) =>
  dayjs.tz(date, TZ).startOf('day').toISOString();

export const endOfDay = (date: string) =>
  dayjs.tz(date, TZ).endOf('day').toISOString();

export const dateRangePresets = () => {
  const d = dayjs().tz(TZ);
  return {
    today: { startDate: d.format('YYYY-MM-DD'), endDate: d.format('YYYY-MM-DD') },
    yesterday: {
      startDate: d.subtract(1, 'day').format('YYYY-MM-DD'),
      endDate: d.subtract(1, 'day').format('YYYY-MM-DD'),
    },
    last7: {
      startDate: d.subtract(6, 'day').format('YYYY-MM-DD'),
      endDate: d.format('YYYY-MM-DD'),
    },
    last30: {
      startDate: d.subtract(29, 'day').format('YYYY-MM-DD'),
      endDate: d.format('YYYY-MM-DD'),
    },
    thisMonth: {
      startDate: d.startOf('month').format('YYYY-MM-DD'),
      endDate: d.endOf('month').format('YYYY-MM-DD'),
    },
    lastMonth: {
      startDate: d.subtract(1, 'month').startOf('month').format('YYYY-MM-DD'),
      endDate: d.subtract(1, 'month').endOf('month').format('YYYY-MM-DD'),
    },
    thisYear: {
      startDate: d.startOf('year').format('YYYY-MM-DD'),
      endDate: d.endOf('year').format('YYYY-MM-DD'),
    },
    allTime: {
      startDate: '2020-01-01',
      endDate: d.add(1, 'year').endOf('year').format('YYYY-MM-DD'),
    },
  };
};

export const calculateNextInvoiceNumber = (invoices: (string | undefined | null)[]): string => {
  const cleanList = invoices
    .map(inv => (typeof inv === 'string' ? inv.trim() : ''))
    .filter(inv => inv.length > 0);

  if (cleanList.length === 0) {
    return '1';
  }

  // 1. Check for pure numbers (with or without leading '#')
  const pureNumericValues: number[] = [];
  for (const inv of cleanList) {
    const stripped = inv.replace(/^#\s*/, '');
    if (/^\d+$/.test(stripped)) {
      pureNumericValues.push(parseInt(stripped, 10));
    }
  }

  if (pureNumericValues.length > 0) {
    const maxVal = Math.max(...pureNumericValues);
    return String(maxVal + 1);
  }

  // 2. Check for alphanumeric patterns ending in digits: e.g. "INV-001", "BILL-197"
  let maxTrailingNum = -1;
  let bestPrefix = '';
  let bestPadLength = 0;

  for (const inv of cleanList) {
    const match = inv.match(/^(.*?)(\d+)$/);
    if (match) {
      const prefix = match[1];
      const digits = match[2];
      const val = parseInt(digits, 10);
      if (val > maxTrailingNum) {
        maxTrailingNum = val;
        bestPrefix = prefix;
        bestPadLength = digits.length;
      }
    }
  }

  if (maxTrailingNum >= 0) {
    const nextVal = maxTrailingNum + 1;
    const padded = String(nextVal).padStart(bestPadLength, '0');
    return `${bestPrefix}${padded}`;
  }

  // 3. Fallback to count + 1
  return String(cleanList.length + 1);
};
