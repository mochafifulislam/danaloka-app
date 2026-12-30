import * as DocumentPicker from 'expo-document-picker';
import * as XLSX from 'xlsx';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';
import { Pocket, Transaction } from '../types/finance';
import { computePocketBalances } from './ledgerEngine';

function downloadWebBlob(content: string | Uint8Array, filename: string, mimeType: string) {
  const blob = new Blob([content as any], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export async function exportToExcel(
  pockets: Pocket[],
  transactions: Transaction[],
  periodLabel: string = 'Semua'
): Promise<string> {
  const balances = computePocketBalances(pockets, transactions);
  const pocketNameMap: Record<string, string> = {};
  pockets.forEach((p) => {
    pocketNameMap[p.id] = p.name;
  });

  // Sheet 1: Ringkasan Saldo Kantong
  const summaryRows = pockets.map((p) => ({
    'Nama Kantong': p.name,
    Tipe: p.type,
    'Saldo Awal (Rp)': p.initialBalance,
    'Saldo Akhir (Rp)': balances[p.id] ?? p.initialBalance,
  }));

  // Sheet 2: Log Transaksi Lengkap
  const txRows = transactions.map((tx) => ({
    Tanggal: tx.date,
    Jenis: tx.type,
    Kategori: tx.category,
    'Kantong Sumber': pocketNameMap[tx.pocketId] ?? tx.pocketId,
    'Kantong Tujuan': tx.toPocketId ? (pocketNameMap[tx.toPocketId] ?? tx.toPocketId) : '-',
    'Nominal (Rp)': tx.amount,
    'Biaya Admin (Rp)': tx.adminFee ?? 0,
    Catatan: tx.note,
  }));

  // Sheet 3: Rekap Pengeluaran per Kategori
  const catTotals: Record<string, number> = {};
  transactions.forEach((tx) => {
    if (tx.type === 'EXPENSE' && !tx.isZeroSpendMarker) {
      catTotals[tx.category] = (catTotals[tx.category] ?? 0) + tx.amount;
    }
  });
  const catRows = Object.entries(catTotals).map(([category, total]) => ({
    Kategori: category,
    'Total Pengeluaran (Rp)': total,
  }));

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summaryRows), 'Ringkasan Kantong');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(txRows), 'Log Transaksi');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(catRows), 'Rekap Kategori');

  const filename = `DanaLoka_${periodLabel.replace(/\s+/g, '_')}.xlsx`;

  if (Platform.OS === 'web') {
    const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    downloadWebBlob(
      new Uint8Array(wbout),
      filename,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    return `Berhasil mengunduh ${filename}`;
  }

  const base64 = XLSX.write(wb, { bookType: 'xlsx', type: 'base64' });
  const fileUri = `${FileSystem.documentDirectory}${filename}`;
  await FileSystem.writeAsStringAsync(fileUri, base64, {
    encoding: FileSystem.EncodingType.Base64,
  });

  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(fileUri, {
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      dialogTitle: 'Ekspor Laporan DanaLoka (.xlsx)',
    });
  }
  return `File tersimpan: ${filename}`;
}

export async function exportBackupJson(pockets: Pocket[], transactions: Transaction[]): Promise<string> {
  const payload = JSON.stringify({ exportedAt: new Date().toISOString(), pockets, transactions }, null, 2);
  const filename = `DanaLoka_Backup_${new Date().toISOString().split('T')[0]}.json`;

  if (Platform.OS === 'web') {
    downloadWebBlob(payload, filename, 'application/json');
    return `Backup ${filename} diunduh`;
  }

  const fileUri = `${FileSystem.documentDirectory}${filename}`;
  await FileSystem.writeAsStringAsync(fileUri, payload, {
    encoding: FileSystem.EncodingType.UTF8,
  });
  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(fileUri, {
      mimeType: 'application/json',
      dialogTitle: 'Backup Data DanaLoka (.json)',
    });
  }
  return `Backup tersimpan: ${filename}`;
}


export async function restoreBackupJson(): Promise<{ pockets: Pocket[]; transactions: Transaction[] } | null> {
  const res = await DocumentPicker.getDocumentAsync({
    type: 'application/json',
    copyToCacheDirectory: true,
  });
  if (res.canceled || !res.assets || res.assets.length === 0) return null;

  const asset = res.assets[0];
  let raw = '';
  if (Platform.OS === 'web') {
    const response = await fetch(asset.uri);
    raw = await response.text();
  } else {
    raw = await FileSystem.readAsStringAsync(asset.uri, {
      encoding: FileSystem.EncodingType.UTF8,
    });
  }

  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed.pockets) || !Array.isArray(parsed.transactions)) {
    throw new Error('Format file backup tidak valid.');
  }
  return { pockets: parsed.pockets, transactions: parsed.transactions };
}

