import { Pocket, Transaction, TransactionCategory } from '../types/finance';

export const DEFAULT_POCKETS: Pocket[] = [
  { id: 'pocket-bank-main', name: 'Rekening Utama', type: 'BANK', initialBalance: 3500000, createdAt: '2026-10-01T00:00:00.000Z' },
  { id: 'pocket-ewallet', name: 'E-Wallet Harian', type: 'EWALLET', initialBalance: 450000, createdAt: '2026-10-01T00:00:00.000Z' },
  { id: 'pocket-cash', name: 'Dompet Tunai', type: 'CASH', initialBalance: 200000, createdAt: '2026-10-01T00:00:00.000Z' },
];

export function autoCategorize(note: string, type: Transaction['type']): TransactionCategory {
  if (type === 'INCOME') return 'Pemasukan Utama / Tambahan';
  if (type === 'ADJUSTMENT') return 'Penyesuaian Saldo';
  const lower = note.toLowerCase();

  if (/(makan|minum|kopi|nasi|sarapan|siang|malam|jajan|snack|air|galon|beras|roti)/.test(lower)) {
    return 'Konsumsi & Harian';
  }
  if (/(listrik|pln|wifi|internet|kuota|pulsa|pdam|kontrakan|kos|sewa|langganan)/.test(lower)) {
    return 'Tagihan & Utilitas';
  }
  if (/(bensin|pertalite|pertamax|ojol|gojek|grab|parkir|kereta|bus|tol|servis)/.test(lower)) {
    return 'Transportasi';
  }
  if (/(obat|dokter|klinik|gym|olahraga|vitamin|sehat|sabun|shampoo)/.test(lower)) {
    return 'Kesehatan & Olahraga';
  }
  if (/(buku|kursus|kelas|kuliah|seminar|sertifikat|print|kertas)/.test(lower)) {
    return 'Pendidikan & Pengembangan';
  }
  if (/(zakat|sedekah|infaq|donasi|orang tua|keluarga)/.test(lower)) {
    return 'Kewajiban & Sosial';
  }
  if (/(admin|biaya|tf|transfer|topup|top up)/.test(lower)) {
    return 'Biaya Admin & Layanan';
  }
  return 'Belanja & Kebutuhan Rumah';
}

export function computePocketBalances(pockets: Pocket[], transactions: Transaction[]): Record<string, number> {
  const balances: Record<string, number> = {};
  pockets.forEach((p) => {
    balances[p.id] = p.initialBalance;
  });

  transactions.forEach((tx) => {
    if (tx.isZeroSpendMarker) return;
    if (tx.type === 'INCOME') {
      balances[tx.pocketId] = (balances[tx.pocketId] ?? 0) + tx.amount;
    } else if (tx.type === 'EXPENSE') {
      balances[tx.pocketId] = (balances[tx.pocketId] ?? 0) - tx.amount;
    } else if (tx.type === 'TRANSFER') {
      const fee = tx.adminFee ?? 0;
      balances[tx.pocketId] = (balances[tx.pocketId] ?? 0) - tx.amount - fee;
      if (tx.toPocketId) {
        balances[tx.toPocketId] = (balances[tx.toPocketId] ?? 0) + tx.amount;
      }
    } else if (tx.type === 'ADJUSTMENT') {
      balances[tx.pocketId] = (balances[tx.pocketId] ?? 0) + tx.amount;
    }
  });

  return balances;
}

export function computeNetWorth(pockets: Pocket[], transactions: Transaction[]): number {
  const balances = computePocketBalances(pockets, transactions);
  return Object.values(balances).reduce((sum, val) => sum + val, 0);
}

export function createDemoTransactions60Days(pockets: Pocket[]): Transaction[] {
  const txs: Transaction[] = [];
  const mainBank = pockets[0]?.id ?? 'pocket-bank-main';
  const ewallet = pockets[1]?.id ?? mainBank;
  const cash = pockets[2]?.id ?? mainBank;

  const today = new Date();
  for (let i = 59; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    const dateStr = d.toISOString().split('T')[0];
    const dayOfWeek = d.getDay();

    if (i === 55 || i === 25) {
      txs.push({
        id: `demo-inc-${i}`,
        date: dateStr,
        type: 'INCOME',
        amount: 2800000,
        pocketId: mainBank,
        category: 'Pemasukan Utama / Tambahan',
        note: 'Pendapatan Bulanan / Proyek',
        createdAt: d.toISOString(),
      });
    }

    if (i % 10 === 0) {
      txs.push({
        id: `demo-trf-${i}`,
        date: dateStr,
        type: 'TRANSFER',
        amount: 300000,
        adminFee: 1000,
        pocketId: mainBank,
        toPocketId: ewallet,
        category: 'Biaya Admin & Layanan',
        note: 'Top-up E-Wallet Harian',
        createdAt: d.toISOString(),
      });
    }

    const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
    const foodAmount = isWeekend ? 45000 + (i % 3) * 10000 : 28000 + (i % 4) * 5000;
    txs.push({
      id: `demo-exp-food-${i}`,
      date: dateStr,
      type: 'EXPENSE',
      amount: foodAmount,
      pocketId: i % 2 === 0 ? ewallet : cash,
      category: 'Konsumsi & Harian',
      note: isWeekend ? 'Makan di luar akhir pekan' : 'Makan siang & air minum',
      createdAt: d.toISOString(),
    });

    if (i % 5 === 0) {
      txs.push({
        id: `demo-exp-tr-${i}`,
        date: dateStr,
        type: 'EXPENSE',
        amount: 25000,
        pocketId: cash,
        category: 'Transportasi',
        note: 'Bensin / Transportasi harian',
        createdAt: d.toISOString(),
      });
    }

    if (i === 40 || i === 10) {
      txs.push({
        id: `demo-exp-bill-${i}`,
        date: dateStr,
        type: 'EXPENSE',
        amount: 150000,
        pocketId: mainBank,
        category: 'Tagihan & Utilitas',
        note: 'Token listrik & kuota internet',
        createdAt: d.toISOString(),
      });
    }
  }
  return txs;
}
