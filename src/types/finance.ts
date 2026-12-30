export type PocketType = 'BANK' | 'EWALLET' | 'CASH' | 'SAVINGS';

export interface Pocket {
  id: string;
  name: string;
  type: PocketType;
  initialBalance: number;
  color?: string;
  isArchived?: boolean;
  createdAt: string;
}

export type TransactionType = 'INCOME' | 'EXPENSE' | 'TRANSFER' | 'ADJUSTMENT';

export const DEFAULT_CATEGORIES = [
  'Konsumsi & Harian',
  'Tagihan & Utilitas',
  'Transportasi',
  'Kesehatan & Olahraga',
  'Pendidikan & Pengembangan',
  'Belanja & Kebutuhan Rumah',
  'Kewajiban & Sosial',
  'Biaya Admin & Layanan',
  'Pemasukan Utama / Tambahan',
  'Penyesuaian Saldo',
] as const;

export const DEFAULT_EXPENSE_CATEGORIES = [
  'Konsumsi & Harian',
  'Tagihan & Utilitas',
  'Transportasi',
  'Kesehatan & Olahraga',
  'Pendidikan & Pengembangan',
  'Belanja & Kebutuhan Rumah',
  'Kewajiban & Sosial',
  'Biaya Admin & Layanan',
] as const;

export const DEFAULT_INCOME_CATEGORIES = [
  'Pemasukan Utama / Tambahan',
  'Bonus & Hadiah',
  'Usaha & Penjualan',
  'Hasil Investasi',
  'Pemasukan Lainnya',
] as const;

export type TransactionCategory =
  | (typeof DEFAULT_CATEGORIES)[number]
  | (typeof DEFAULT_EXPENSE_CATEGORIES)[number]
  | (typeof DEFAULT_INCOME_CATEGORIES)[number];

export interface Transaction {
  id: string;
  date: string; // YYYY-MM-DD
  type: TransactionType;
  amount: number;
  pocketId: string;
  toPocketId?: string;
  adminFee?: number;
  category: TransactionCategory;
  note: string;
  isZeroSpendMarker?: boolean;
  createdAt: string;
}

export interface ForecastPoint {
  dayOffset: number;
  date: string;
  predictedBalance: number;
  lowerBound: number;
  upperBound: number;
}

export interface DriftAlert {
  isDrifting: boolean;
  zScore: number;
  pctChange: number;
  message: string;
}

export interface ForecastResult {
  mode: 'CONFORMAL_TIMESERIES' | 'DETERMINISTIC_FALLBACK';
  dataDaysCount: number;
  avgDailyExpense: number;
  medianBurnRate: number;
  upperBurnRate: number;
  runwayDaysMedian: number | null;
  runwayDaysConservative: number | null;
  points: ForecastPoint[];
  drift: DriftAlert;
}

export interface CategoryConfig {
  id: string;
  name: string;
  type: 'EXPENSE' | 'INCOME' | 'BOTH';
  archived?: boolean;
  keywords?: string[];
}

export interface SecurityConfig {
  pinHash?: string; // simpan hash/SHA atau salt, bukan PIN polos
  biometricEnabled: boolean;
  autoLockSeconds: 0 | 30 | 60 | 300;
}
