import { ForecastPoint, ForecastResult, Transaction } from '../types/finance';

const toLocalDateKey = (date: Date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

function buildContinuousDailySeries(transactions: Transaction[]): { dates: string[]; values: number[]; observedDays: number } {
  const dailyMap: Record<string, number> = {};
  transactions.forEach((tx) => {
    if (tx.type === 'EXPENSE' && !tx.isZeroSpendMarker) {
      dailyMap[tx.date] = (dailyMap[tx.date] ?? 0) + tx.amount;
    } else if (tx.type === 'TRANSFER' && (tx.adminFee ?? 0) > 0) {
      dailyMap[tx.date] = (dailyMap[tx.date] ?? 0) + (tx.adminFee ?? 0);
    } else if (tx.isZeroSpendMarker && dailyMap[tx.date] === undefined) {
      dailyMap[tx.date] = 0;
    }
  });

  const keys = Object.keys(dailyMap).sort();
  if (keys.length === 0) return { dates: [], values: [], observedDays: 0 };

  const start = new Date(keys[0] + 'T00:00:00');
  const end = new Date(Math.max(new Date().getTime(), new Date(keys[keys.length - 1] + 'T00:00:00').getTime()));
  const dates: string[] = [];
  const values: number[] = [];

  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const key = toLocalDateKey(d);
    dates.push(key);
    values.push(dailyMap[key] ?? 0);
  }

  return { dates, values, observedDays: keys.length };
}

function getMedian(arr: number[]): number {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function getTrimmedMean(arr: number[], trimRatio = 0.1): number {
  if (arr.length === 0) return 0;
  if (arr.length < 10) return arr.reduce((a, b) => a + b, 0) / arr.length;
  const sorted = [...arr].sort((a, b) => a - b);
  const k = Math.floor(sorted.length * trimRatio);
  const trimmed = sorted.slice(k, sorted.length - k);
  return trimmed.reduce((a, b) => a + b, 0) / trimmed.length;
}

export function runCashflowForecast(
  currentNetWorth: number,
  transactions: Transaction[],
  horizonDays: number = 30,
  dailySavingSimulation: number = 0
): ForecastResult {
  const { values, observedDays } = buildContinuousDailySeries(transactions);
  const n = values.length;

  if (n === 0 || observedDays === 0) {
    return {
      mode: 'DETERMINISTIC_FALLBACK',
      dataDaysCount: 0,
      avgDailyExpense: 0,
      medianBurnRate: 0,
      upperBurnRate: 0,
      runwayDaysMedian: null,
      runwayDaysConservative: null,
      points: [],
      drift: {
        isDrifting: false,
        zScore: 0,
        pctChange: 0,
        message: 'Catat transaksi pertama Anda atau atur Target Budget Harian di atas untuk melihat estimasi arus kas.',
      },
    };
  }

  // Outlier-robust burn rate (Trimmed Mean)
  const robustMean = getTrimmedMean(values, 0.1);
  const effectiveBurn = Math.max(0, robustMean - dailySavingSimulation);

  // Split Conformal Residual Quantile (alpha = 0.10 => q90)
  const residuals = values.map((v) => Math.abs(v - robustMean)).sort((a, b) => a - b);
  const qIdx = Math.min(residuals.length - 1, Math.floor(0.9 * residuals.length));
  const q90 = residuals[qIdx] ?? 0;

  const isConformal = n >= 14 && observedDays >= 7;
  const upperBurn = Math.max(0, effectiveBurn + (isConformal ? q90 * 0.35 : effectiveBurn * 0.2));

  // Robust Drift Alert menggunakan Modified Z-Score (MAD) dengan variance floor
  let driftZ = 0;
  let pctChange = 0;
  let isDrifting = false;
  let driftMessage = 'Pola pengeluaran 7 hari terakhir masih stabil terhadap rata-rata historis.';

  if (isConformal) {
    const recent = values.slice(-7);
    const baseline = values.slice(0, -7);
    const bMed = getMedian(baseline);
    const absDevs = baseline.map((v) => Math.abs(v - bMed));
    const mad = Math.max(getMedian(absDevs), 5000); // variance floor Rp 5.000
    const rMean = recent.reduce((a, b) => a + b, 0) / recent.length;
    const bMean = baseline.reduce((a, b) => a + b, 0) / baseline.length;

    driftZ = (0.6745 * (rMean - bMed)) / mad;
    pctChange = bMean > 0 ? ((rMean - bMean) / bMean) * 100 : 0;

    if (driftZ > 2.0 && pctChange > 15) {
      isDrifting = true;
      driftMessage = `Pengeluaran 7 hari terakhir naik ${pctChange.toFixed(0)}% dari pola biasa. Pertimbangkan mengerem pengeluaran harian.`;
    } else if (driftZ < -2.0 && pctChange < -15) {
      driftMessage = `Bagus! Pengeluaran 7 hari terakhir turun ${Math.abs(pctChange).toFixed(0)}% lebih hemat dari biasanya.`;
    }
  }

  const points: ForecastPoint[] = [];
  const today = new Date();
  for (let h = 1; h <= horizonDays; h++) {
    const d = new Date(today);
    d.setDate(today.getDate() + h);
    const pred = currentNetWorth - effectiveBurn * h;
    const margin = isConformal ? q90 * Math.sqrt(h) * 0.35 : effectiveBurn * 0.2 * h;
    points.push({
      dayOffset: h,
      date: toLocalDateKey(d),
      predictedBalance: Math.round(pred),
      lowerBound: Math.round(pred - margin),
      upperBound: Math.round(pred + margin),
    });
  }

  const runwayMedian = effectiveBurn > 0 ? Math.max(0, Math.floor(currentNetWorth / effectiveBurn)) : null;
  const runwayConservative = upperBurn > 0 ? Math.max(0, Math.floor(currentNetWorth / upperBurn)) : null;

  return {
    mode: isConformal ? 'CONFORMAL_TIMESERIES' : 'DETERMINISTIC_FALLBACK',
    dataDaysCount: n,
    avgDailyExpense: Math.round(robustMean),
    medianBurnRate: Math.round(effectiveBurn),
    upperBurnRate: Math.round(upperBurn),
    runwayDaysMedian: runwayMedian,
    runwayDaysConservative: runwayConservative,
    points,
    drift: {
      isDrifting,
      zScore: Number(driftZ.toFixed(2)),
      pctChange: Number(pctChange.toFixed(1)),
      message: driftMessage,
    },
  };
}

