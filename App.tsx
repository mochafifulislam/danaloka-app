import * as Application from "expo-application";
import React, { useEffect, useRef, useMemo, useState } from 'react';
import { Animated, Image, Keyboard, Linking, PanResponder, Platform, Switch, View } from 'react-native';
import {
  KeyboardAvoidingView,
  AppState,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Ionicons } from '@expo/vector-icons';
import Constants from 'expo-constants';
import { StatusBar } from 'expo-status-bar';
import { LinearGradient } from 'expo-linear-gradient';
import * as LocalAuthentication from 'expo-local-authentication';
import {
  DEFAULT_CATEGORIES,
  DEFAULT_EXPENSE_CATEGORIES,
  DEFAULT_INCOME_CATEGORIES,
  Pocket,
  PocketType,
  Transaction,
  TransactionCategory,
  TransactionType,
} from './src/types/finance';
import {
  autoCategorize,
  computeNetWorth,
  computePocketBalances,
} from './src/engine/ledgerEngine';
import { runCashflowForecast } from './src/engine/forecastEngine';
import { exportBackupJson, exportToExcel, restoreBackupJson } from './src/engine/exportEngine';
import {
  cancelAllDanaLokaReminders,
  cancelReminders,
  scheduleDailyReminder,
  sendBudgetExceededNotification,
  syncMonthlyBillReminders,
} from './src/engine/notificationEngine';
import { ForecastChart } from './src/components/ForecastChart';
import { ErrorBoundary } from './src/components/ErrorBoundary';

const STORAGE_POCKETS = '@danaloka_pockets_v2';
const STORAGE_TXS = '@danaloka_txs_v2';
const STORAGE_BUDGET = '@danaloka_budget_v2';
const STORAGE_ONBOARDED = '@danaloka_onboarded_v2';
const STORAGE_REMINDER = '@danaloka_reminder_v2';
const STORAGE_CATEGORIES = '@danaloka_categories_v1';
const STORAGE_INCOME_CATEGORIES = '@danaloka_income_categories_v1';
const STORAGE_OWNER_NAME = '@danaloka_owner_name_v1';
const STORAGE_BILLS = '@danaloka_manual_bills_v1';
const STORAGE_GOAL = '@danaloka_goal_target_v1';
const STORAGE_GOALS = '@danaloka_goals_v2';
const STORAGE_ANALYTICS_TAB = '@danaloka_analytics_tab_v1';
const STORAGE_UPDATE_BANNER_DISMISSED = '@danaloka_update_banner_dismissed_v1';
const STORAGE_MONTHLY_BUDGET = '@danaloka_monthly_budget_v1';
const REMOTE_VERSION_URL = "https://raw.githubusercontent.com/mochafifulislam/danaloka-app/master/version.json"; // Optional URL returning { "version": "1.0.1", "versionCode": 3 }.
const UPDATE_CHECK_TIMEOUT_MS = 5000;
const INSTALLED_APP_VERSION = Constants.expoConfig?.version?.trim() || '';
const INSTALLED_ANDROID_VERSION_CODE = Constants.expoConfig?.android?.versionCode ?? null;
const INSTALLED_VERSION_LABEL = INSTALLED_APP_VERSION ||
  (INSTALLED_ANDROID_VERSION_CODE !== null ? `Build ${INSTALLED_ANDROID_VERSION_CODE}` : 'Tidak diketahui');

type ManualBill = { id: string; name: string; amount: number; dueDay: number };
type SavingsGoal = { id: string; name: string; targetAmount: number; pocketId: string; targetDate: string };
type AnalyticsSection = 'summary' | 'planner' | 'goals';
type ToastTone = 'success' | 'error' | 'warning';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const compareVersions = (left: string, right: string): number | null => {
  const parse = (value: string) => {
    const normalized = value.trim().replace(/^v/i, '');
    if (!/^\d+(?:\.\d+)*$/.test(normalized)) return null;
    return normalized.split('.').map(Number);
  };
  const leftParts = parse(left);
  const rightParts = parse(right);
  if (!leftParts || !rightParts) return null;

  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
};

const POCKET_CARD_COLORS = [
  '#0F3D3E',
  '#3F3F46',
  '#1A5F5A',
  '#334155',
  '#0F766E',
  '#475569',
  '#1D4ED8',
  '#7C2D12',
] as const;
const ZERO_POCKETS: Pocket[] = [
  { id: 'pocket-bank', name: 'Rekening Utama', type: 'BANK', initialBalance: 0, color: POCKET_CARD_COLORS[0], createdAt: new Date().toISOString() },
  { id: 'pocket-ewallet', name: 'E-Wallet Utama', type: 'EWALLET', initialBalance: 0, color: POCKET_CARD_COLORS[1], createdAt: new Date().toISOString() },
  { id: 'pocket-cash', name: 'Dompet Tunai', type: 'CASH', initialBalance: 0, color: POCKET_CARD_COLORS[2], createdAt: new Date().toISOString() },
];
const normalizePocketColors = (pockets: Pocket[]): Pocket[] =>
  pockets.map((pocket, index) => ({
    ...pocket,
    color: typeof pocket.color === 'string' && /^#[\da-f]{6}$/i.test(pocket.color)
      ? pocket.color
      : POCKET_CARD_COLORS[index % POCKET_CARD_COLORS.length],
  }));

const formatRp = (val: number) =>
  (val < 0 ? '-' : '') +
  'Rp ' +
  Math.abs(Math.round(val))
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');

const displayTransactionNote = (transaction: Transaction) =>
  transaction.type === 'TRANSFER' && transaction.note === 'Transfer Antar Akun'
    ? 'Pindah antar akun'
    : transaction.note;

const displayTransactionAmount = (transaction: Transaction) => {
  if (transaction.isZeroSpendMarker) return 'Rp 0';
  const prefix = transaction.type === 'INCOME' || (transaction.type === 'ADJUSTMENT' && transaction.amount > 0)
    ? '+'
    : transaction.type === 'EXPENSE'
    ? '-'
    : '';
  return `${prefix}${formatRp(transaction.amount)}`;
};

const transactionAmountColor = (transaction: Transaction) =>
  transaction.isZeroSpendMarker
    ? '#B45309'
    : transaction.type === 'INCOME' || (transaction.type === 'ADJUSTMENT' && transaction.amount > 0)
    ? '#15803D'
    : transaction.type === 'EXPENSE' || (transaction.type === 'ADJUSTMENT' && transaction.amount < 0)
    ? '#B91C1C'
    : '#0F766E';

const hashPinLocal = (pin: string) => {
  let h = 2166136261;
  for (let i = 0; i < pin.length; i++) {
    h ^= pin.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
};

const formatDigits = (raw: string) => {
  const digits = raw.replace(/[^0-9]/g, '');
  if (!digits) return '';
  return parseInt(digits, 10)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
};

const dateKey = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

const parseDateKey = (value: string) => {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day);
};

const isSavingsGoal = (value: unknown): value is SavingsGoal => {
  if (!value || typeof value !== 'object') return false;
  const goal = value as Record<string, unknown>;
  if (
    typeof goal.id !== 'string' ||
    typeof goal.name !== 'string' ||
    typeof goal.targetAmount !== 'number' ||
    !Number.isFinite(goal.targetAmount) ||
    goal.targetAmount <= 0 ||
    typeof goal.pocketId !== 'string' ||
    typeof goal.targetDate !== 'string'
  ) return false;
  const parsedDate = parseDateKey(goal.targetDate);
  return dateKey(parsedDate) === goal.targetDate;
};

const dateKeyAfterDays = (days: number) => {
  const target = new Date();
  target.setHours(0, 0, 0, 0);
  target.setDate(target.getDate() + days);
  return dateKey(target);
};

const daysUntilDateKey = (targetDate: string) => {
  const [year, month, day] = targetDate.split('-').map(Number);
  const targetUtc = Date.UTC(year, month - 1, day);
  const today = new Date();
  const todayUtc = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((targetUtc - todayUtc) / 86_400_000);
};

const normalizeCategories = (value: unknown, fallback: readonly string[]): string[] => {
  if (!Array.isArray(value)) return [...fallback];
  const savedNames = value.filter((name): name is string => typeof name === 'string');
  const seen = new Set<string>();
  return savedNames.reduce<string[]>((result, name) => {
    const clean = name.trim();
    const key = clean.toLowerCase();
    if (clean && !seen.has(key)) {
      seen.add(key);
      result.push(clean);
    }
    return result;
  }, []);
};

function DanaLokaApp() {
  const insets = useSafeAreaInsets();
  const [activeTab, setActiveTab] = useState<'home' | 'analytics' | 'ledger'>('home');
  const [hideBalance, setHideBalance] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [showNotifModal, setShowNotifModal] = useState(false);
  const [showPrivacyModal, setShowPrivacyModal] = useState(false);
  const [showResetConfirmModal, setShowResetConfirmModal] = useState(false);
  const [resetError, setResetError] = useState('');
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [isCheckingUpdate, setIsCheckingUpdate] = useState(false);
  const [updateCheckStatus, setUpdateCheckStatus] = useState('');
  const [availableUpdateVersion, setAvailableUpdateVersion] = useState<string | null>(null);
  const [updateDownloadUrl, setUpdateDownloadUrl] = useState<string | null>(null);
  const [showUpdateGuide, setShowUpdateGuide] = useState(false);
  const [showPocketManagerModal, setShowPocketManagerModal] = useState(false);
  const [showUpdateBanner, setShowUpdateBanner] = useState(true);
  const [showTxModal, setShowTxModal] = useState(false);
  const [showAddPocketModal, setShowAddPocketModal] = useState(false);
  const [showCategoryModal, setShowCategoryModal] = useState(false);
  const [pendingPocketDeleteId, setPendingPocketDeleteId] = useState<string | null>(null);
  const [returnToTxAfterCategoryManager, setReturnToTxAfterCategoryManager] = useState(false);
  const [editingTxId, setEditingTxId] = useState<string | null>(null);
  const [expenseCategories, setExpenseCategories] = useState<string[]>([...DEFAULT_EXPENSE_CATEGORIES]);
  const [incomeCategories, setIncomeCategories] = useState<string[]>([...DEFAULT_INCOME_CATEGORIES]);
  const [categoryManagementType, setCategoryManagementType] = useState<'EXPENSE' | 'INCOME'>('EXPENSE');
  const [categoryAnalysisType, setCategoryAnalysisType] = useState<'EXPENSE' | 'INCOME'>('EXPENSE');
  const [newCatName, setNewCatName] = useState('');
  const [editingCategory, setEditingCategory] = useState<string | null>(null);
  const [editCategoryName, setEditCategoryName] = useState('');
  const [pendingCategoryDelete, setPendingCategoryDelete] = useState<string | null>(null);
  const [categoryLoadError, setCategoryLoadError] = useState(false);
  const [isLocked, setIsLocked] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [currentPinInput, setCurrentPinInput] = useState('');
  const [pinChangeVerified, setPinChangeVerified] = useState(false);
  const [savedPinHash, setSavedPinHash] = useState<string | null>(null);
  const [showPinSetupModal, setShowPinSetupModal] = useState(false);
  const [newPinInput, setNewPinInput] = useState('');
  const [pinSetupError, setPinSetupError] = useState('');
  const [biometricMessage, setBiometricMessage] = useState('');
  const [biometricEnabled, setBiometricEnabled] = useState(false);
  const [securityLoadFailed, setSecurityLoadFailed] = useState(false);
  const [autoLockSec, setAutoLockSec] = useState<0 | 30 | 60 | 300>(60);
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const [pockets, setPockets] = useState<Pocket[]>(ZERO_POCKETS);
  const pocketsRef = useRef(pockets);
  const dragPocketIdRef = useRef<string | null>(null);
  const dragStartIndexRef = useRef(0);
  const dragStartXRef = useRef(0);
  const [draggingPocketId, setDraggingPocketId] = useState<string | null>(null);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [dailyBudget, setDailyBudget] = useState('');
  const [dailyBudgetDraft, setDailyBudgetDraft] = useState('');
  const [monthlyBudget, setMonthlyBudget] = useState('');
  const [monthlyBudgetDraft, setMonthlyBudgetDraft] = useState('');
  const [isEditingBudget, setIsEditingBudget] = useState(false); // Kosong default, menunggu input user
  const [isEditingMonthlyBudget, setIsEditingMonthlyBudget] = useState(false);
  const [dailySavingSim, setDailySavingSim] = useState(0);
  const [customSaveInput, setCustomSaveInput] = useState('');
  const [showSavingsSimulationModal, setShowSavingsSimulationModal] = useState(false);
  const [reminderOn, setReminderOn] = useState(false);
  const reminderCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reminderSaveAttemptRef = useRef(0);
  const [reminderHour, setReminderHour] = useState(20);
  const [reminderMinute, setReminderMinute] = useState(30);
  const [reminderTime, setReminderTime] = useState('20:30');
  const [statusMsg, setStatusMsg] = useState('');
  const [statusTone, setStatusTone] = useState<ToastTone>('success');
  const [ownerName, setOwnerName] = useState('');
  const [ownerNameDraft, setOwnerNameDraft] = useState('');
  const [analyticsSection, setAnalyticsSection] = useState<AnalyticsSection>('summary');
  const [showForecastChartModal, setShowForecastChartModal] = useState(false);
  const [goals, setGoals] = useState<SavingsGoal[]>([]);
  const [goalNameInput, setGoalNameInput] = useState('');
  const [goalAmountInput, setGoalAmountInput] = useState('');
  const [isGoalFormExpanded, setIsGoalFormExpanded] = useState(false);
  const [goalTargetDate, setGoalTargetDate] = useState(() => dateKeyAfterDays(30));
  const [selectedGoalPocketId, setSelectedGoalPocketId] = useState('');
  const [showGoalPocketDropdown, setShowGoalPocketDropdown] = useState(false);
  const [pendingGoalDeleteId, setPendingGoalDeleteId] = useState<string | null>(null);
  const [manualBills, setManualBills] = useState<ManualBill[]>([]);
  const [billNameInput, setBillNameInput] = useState('');
  const [billAmountInput, setBillAmountInput] = useState('');
  const [billDueDayInput, setBillDueDayInput] = useState('');
  const [isBillsPlannerExpanded, setIsBillsPlannerExpanded] = useState(false);
  const [isBillFormExpanded, setIsBillFormExpanded] = useState(false);
  const [showCalendarModal, setShowCalendarModal] = useState(false);
  const [calendarTarget, setCalendarTarget] = useState<'start' | 'end' | 'goal' | 'transaction'>('start');
  const [calendarCursor, setCalendarCursor] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const [privacyCurtainVisible, setPrivacyCurtainVisible] = useState(false);
  const statusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const analyticsTabSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const billSyncCountRef = useRef<number | null>(null);
  const billReminderSyncRef = useRef<Promise<void>>(Promise.resolve());
  const dueBillNoticeKeyRef = useRef('');
  const bgAtRef = React.useRef<number | null>(null);

  // Filter Mutasi
  const [searchQuery, setSearchQuery] = useState('');
  const [periodFilter, setPeriodFilter] = useState<'ALL' | 'WEEK' | 'MONTH' | 'YEAR' | 'CUSTOM'>('ALL');
  const [rangeStart, setRangeStart] = useState('');
  const [rangeEnd, setRangeEnd] = useState('');
  const [pocketFilter, setPocketFilter] = useState<string>('ALL');

  // Onboarding Inputs
  const [obBank, setObBank] = useState('');
  const [obEwallet, setObEwallet] = useState('');
  const [obCash, setObCash] = useState('');
  const [obBudget, setObBudget] = useState('');

  // Modal Transaksi
  const [txType, setTxType] = useState<TransactionType>('EXPENSE');
  const [txAmount, setTxAmount] = useState('');
  const [txAdminFee, setTxAdminFee] = useState('');
  const [txNote, setTxNote] = useState('');
  const [txDate, setTxDate] = useState(() => dateKey(new Date()));
  const [txCategoryOverride, setTxCategoryOverride] = useState<TransactionCategory | null>(null);
  const [txCustomCategory, setTxCustomCategory] = useState('');
  const [showTxCustomCategory, setShowTxCustomCategory] = useState(false);
  const [showTxCategoryOptions, setShowTxCategoryOptions] = useState(false);
  const [focusedTxField, setFocusedTxField] = useState<'amount' | 'note' | 'category' | 'fee' | null>(null);
  const [txPocketId, setTxPocketId] = useState(ZERO_POCKETS[0].id);
  const [txToPocketId, setTxToPocketId] = useState(ZERO_POCKETS[1].id);

  // Form sumber dana
  const [newPocketName, setNewPocketName] = useState('');
  const [newPocketType, setNewPocketType] = useState<PocketType>('BANK');
  const [newPocketBalance, setNewPocketBalance] = useState('');
  const [editingPocketId, setEditingPocketId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');
  const [reconcilePocketId, setReconcilePocketId] = useState<string | null>(null);
  const [reconcileActualText, setReconcileActualText] = useState('');
  const [pocketEditorError, setPocketEditorError] = useState('');
  const [returnToPocketManagerAfterEdit, setReturnToPocketManagerAfterEdit] = useState(false);
  const [colorPickerPocketId, setColorPickerPocketId] = useState<string | null>(null);

  const [showAccountFilterModal, setShowAccountFilterModal] = useState(false);
  const [showPeriodFilterModal, setShowPeriodFilterModal] = useState(false);

  const [showIntroSplash, setShowIntroSplash] = useState(true);
  const [securityReady, setSecurityReady] = useState(false);
  const [splashAnimationComplete, setSplashAnimationComplete] = useState(false);
  const [storedDataReady, setStoredDataReady] = useState(false);
  const introOpacity = useRef(new Animated.Value(0)).current;
  const introScale = useRef(new Animated.Value(0.94)).current;
  const introTranslateY = useRef(new Animated.Value(16)).current;

  const authenticateWithBiometrics = async () => {
    if (Platform.OS !== 'android') {
      setBiometricMessage('Biometrik tersedia di APK Android. Masukkan PIN untuk membuka aplikasi.');
      return;
    }

    try {
      const hasHardware = await LocalAuthentication.hasHardwareAsync();
      const isEnrolled = hasHardware && await LocalAuthentication.isEnrolledAsync();
      if (!isEnrolled) {
        setBiometricMessage('Biometrik tidak tersedia atau belum diatur di perangkat. Masukkan PIN.');
        return;
      }

      const result = await LocalAuthentication.authenticateAsync({
        promptMessage: 'Buka DanaLoka',
        cancelLabel: 'Gunakan PIN',
        disableDeviceFallback: true,
      });
      if (result.success) {
        setPinInput('');
        setIsLocked(false);
        setBiometricMessage('');
      } else {
        setBiometricMessage('Autentikasi biometrik tidak berhasil. Masukkan PIN untuk melanjutkan.');
      }
    } catch {
      setBiometricMessage('Biometrik tidak dapat digunakan. Masukkan PIN untuk melanjutkan.');
    }
  };

  const handleBiometricToggle = async (enabled: boolean) => {
    setPinSetupError('');
    if (Platform.OS !== 'android') {
      setPinSetupError('Biometrik hanya tersedia di APK Android. Gunakan PIN di platform ini.');
      return;
    }
    if (!savedPinHash) {
      setPinSetupError('Simpan PIN terlebih dahulu sebelum mengaktifkan biometrik.');
      return;
    }

    try {
      if (enabled) {
        const hasHardware = await LocalAuthentication.hasHardwareAsync();
        const isEnrolled = hasHardware && await LocalAuthentication.isEnrolledAsync();
        if (!isEnrolled) {
          setPinSetupError('Atur sidik jari atau biometrik perangkat terlebih dahulu.');
          return;
        }
      }
      await AsyncStorage.setItem('@danaloka_bio_v1', String(enabled));
      setBiometricEnabled(enabled);
    } catch {
      setPinSetupError('Pengaturan biometrik tidak dapat disimpan. Coba lagi.');
    }
  };

  const loadSecurityPreferences = async () => {
    try {
      const [h, sec, bio] = await Promise.all([
        AsyncStorage.getItem('@danaloka_pin_hash_v1'),
        AsyncStorage.getItem('@danaloka_autolock_v1'),
        AsyncStorage.getItem('@danaloka_bio_v1'),
      ]);
      if (h) {
        setSavedPinHash(h);
        setIsLocked(true);
      }
      const enabled = bio === 'true' && Boolean(h);
      setBiometricEnabled(enabled);
      if (bio === 'true' && !h) await AsyncStorage.setItem('@danaloka_bio_v1', 'false');
      if (sec) setAutoLockSec((Number(sec) || 60) as 0 | 30 | 60 | 300);
      setSecurityLoadFailed(false);
    } catch {
      setSecurityLoadFailed(true);
    } finally {
      setSecurityReady(true);
    }
  };

  useEffect(() => {
    const useNativeDriver = Platform.OS !== 'web';
    let dwellTimer: ReturnType<typeof setTimeout> | null = null;
    const entrance = Animated.parallel([
      Animated.timing(introOpacity, {
        toValue: 1,
        duration: 900,
        useNativeDriver,
      }),
      Animated.timing(introScale, {
        toValue: 1,
        duration: 900,
        useNativeDriver,
      }),
      Animated.timing(introTranslateY, {
        toValue: 0,
        duration: 900,
        useNativeDriver,
      }),
    ]);
    entrance.start(({ finished }) => {
      if (!finished) return;
      dwellTimer = setTimeout(() => setSplashAnimationComplete(true), 800);
    });

    return () => {
      if (dwellTimer) clearTimeout(dwellTimer);
      entrance.stop();
      introOpacity.stopAnimation();
      introScale.stopAnimation();
      introTranslateY.stopAnimation();
    };
  }, [introOpacity, introScale, introTranslateY]);

  useEffect(() => {
    if (securityReady && splashAnimationComplete) setShowIntroSplash(false);
  }, [securityReady, splashAnimationComplete]);

  useEffect(() => {
    (async () => {
      try {
        const [savedP, savedT, savedB, savedOb, savedRem, savedOwner, savedBills, savedGoal, savedAnalyticsTab, savedBannerDismissed, savedMonthlyBudget, savedGoals] = await Promise.all([
          AsyncStorage.getItem(STORAGE_POCKETS),
          AsyncStorage.getItem(STORAGE_TXS),
          AsyncStorage.getItem(STORAGE_BUDGET),
          AsyncStorage.getItem(STORAGE_ONBOARDED),
          AsyncStorage.getItem(STORAGE_REMINDER),
          AsyncStorage.getItem(STORAGE_OWNER_NAME),
          AsyncStorage.getItem(STORAGE_BILLS),
          AsyncStorage.getItem(STORAGE_GOAL),
          AsyncStorage.getItem(STORAGE_ANALYTICS_TAB),
          AsyncStorage.getItem(STORAGE_UPDATE_BANNER_DISMISSED),
          AsyncStorage.getItem(STORAGE_MONTHLY_BUDGET),
          AsyncStorage.getItem(STORAGE_GOALS),
        ]);
        setShowUpdateBanner(savedBannerDismissed !== 'true');
        if (savedP) setPockets(normalizePocketColors(JSON.parse(savedP)));
        if (savedT) setTransactions(JSON.parse(savedT));
        if (savedB !== null) {
          setDailyBudget(savedB);
          setDailyBudgetDraft(savedB);
        }
        if (savedMonthlyBudget !== null) {
          setMonthlyBudget(savedMonthlyBudget);
          setMonthlyBudgetDraft(savedMonthlyBudget);
        }
        if (savedOwner !== null) setOwnerName(savedOwner);
        if (savedBills) {
          try {
            const parsedBills: unknown = JSON.parse(savedBills);
            if (!Array.isArray(parsedBills)) throw new Error('Invalid bill list');
            setManualBills(parsedBills.filter((bill): bill is ManualBill =>
              Boolean(bill) && typeof bill.id === 'string' && typeof bill.name === 'string' &&
              Number.isFinite(bill.amount) && bill.amount > 0 && Number.isInteger(bill.dueDay) &&
              bill.dueDay >= 1 && bill.dueDay <= 31
            ));
          } catch {
            notify('Daftar tagihan tersimpan tidak valid; mulai dengan perencana kosong.', 'error');
          }
        }
        if (savedGoal) {
          const parsedGoal: unknown = JSON.parse(savedGoal);
          if (parsedGoal && typeof parsedGoal === 'object') {
            const goal = parsedGoal as { amount?: unknown; days?: unknown };
            if (typeof goal.amount === 'string') setGoalAmountInput(goal.amount);
            if (typeof goal.days === 'string') {
              const days = Number.parseInt(goal.days, 10);
              if (Number.isInteger(days) && days > 0) setGoalTargetDate(dateKeyAfterDays(days));
            }
          }
        }
        if (savedGoals !== null) {
          try {
            const parsedGoals: unknown = JSON.parse(savedGoals);
            if (!Array.isArray(parsedGoals)) throw new Error('Invalid saved goals');
            const validGoals = parsedGoals.filter(isSavingsGoal);
            setGoals(validGoals);
            if (validGoals.length !== parsedGoals.length) {
              notify('Sebagian target tersimpan tidak valid dan tidak dapat dimuat.', 'error');
            }
          } catch {
            notify('Daftar target tersimpan tidak valid.', 'error');
          }
        }
        if (savedAnalyticsTab === 'planner' || savedAnalyticsTab === 'goals') {
          setAnalyticsSection(savedAnalyticsTab);
        }
        try {
          const savedCats = await AsyncStorage.getItem(STORAGE_CATEGORIES);
          const legacyCategories = savedCats
            ? JSON.parse(savedCats) as unknown
            : [...DEFAULT_EXPENSE_CATEGORIES];
          if (!Array.isArray(legacyCategories)) throw new Error('Invalid saved expense categories');
          const normalizedExpenseCategories = normalizeCategories(
            legacyCategories,
            DEFAULT_EXPENSE_CATEGORIES
          );
          setExpenseCategories(normalizedExpenseCategories);

          const savedIncomeCats = await AsyncStorage.getItem(STORAGE_INCOME_CATEGORIES);
          if (savedIncomeCats) {
            const parsedIncomeCategories: unknown = JSON.parse(savedIncomeCats);
            if (!Array.isArray(parsedIncomeCategories)) throw new Error('Invalid saved income categories');
            setIncomeCategories(normalizeCategories(parsedIncomeCategories, DEFAULT_INCOME_CATEGORIES));
          } else {
            const legacyDefaultNames = new Set(
              DEFAULT_CATEGORIES.map((category) => category.toLowerCase())
            );
            const legacyCustomCategories = normalizedExpenseCategories.filter(
              (category) => !legacyDefaultNames.has(category.toLowerCase())
            );
            setIncomeCategories(
              normalizeCategories(
                [...DEFAULT_INCOME_CATEGORIES, ...legacyCustomCategories],
                DEFAULT_INCOME_CATEGORIES
              )
            );
          }
        } catch {
          setCategoryLoadError(true);
        }
        if (savedRem) {
          const parsed = JSON.parse(savedRem);
          setReminderOn(Boolean(parsed.on));
          if (typeof parsed.time === 'string') {
            const [hour, minute] = parsed.time.split(':').map(Number);
            if (Number.isInteger(hour) && hour >= 0 && hour <= 23 && Number.isInteger(minute) && minute >= 0 && minute <= 59) {
              setReminderHour(hour);
              setReminderMinute(minute);
              setReminderTime(pad2(hour) + ':' + pad2(minute));
            }
          }
        }
        if (!savedOb) {
          setShowOnboarding(true);
        }
      } catch {
        notify('Sebagian data lokal tidak dapat dimuat. Periksa penyimpanan perangkat.', 'error');
      } finally {
        setStoredDataReady(true);
      }
    })();
  }, []);

  useEffect(() => {
    if (!storedDataReady) return;
    AsyncStorage.setItem(STORAGE_POCKETS, JSON.stringify(pockets)).catch(() =>
      notify('Perubahan sumber dana tidak dapat disimpan di perangkat.', 'error')
    );
  }, [pockets, storedDataReady]);

  useEffect(() => {
    pocketsRef.current = pockets;
  }, [pockets]);

  useEffect(() => {
    if (pocketFilter !== 'ALL' && !pockets.some((pocket) => pocket.id === pocketFilter)) {
      setPocketFilter('ALL');
    }
  }, [pockets, pocketFilter]);

  useEffect(() => {
    if (!storedDataReady) return;
    AsyncStorage.setItem(STORAGE_TXS, JSON.stringify(transactions)).catch(() => {});
  }, [transactions, storedDataReady]);

  useEffect(() => {
    if (!storedDataReady) return;
    AsyncStorage.setItem(STORAGE_BUDGET, dailyBudget).catch(() => {});
  }, [dailyBudget, storedDataReady]);

  useEffect(() => {
    if (!storedDataReady) return;
    AsyncStorage.setItem(STORAGE_MONTHLY_BUDGET, monthlyBudget).catch(() => notify('Budget bulanan tidak dapat disimpan.', 'error'));
  }, [monthlyBudget, storedDataReady]);

  useEffect(() => {
    if (!storedDataReady) return;
    AsyncStorage.setItem(STORAGE_GOALS, JSON.stringify(goals)).catch(() =>
      notify('Daftar target tidak dapat disimpan.', 'error')
    );
  }, [goals, storedDataReady]);

  useEffect(() => {
    if (!storedDataReady) return;
    AsyncStorage.setItem(STORAGE_REMINDER, JSON.stringify({ on: reminderOn, time: reminderTime })).catch(() => {});
  }, [reminderOn, reminderTime, storedDataReady]);

  useEffect(() => {
    if (!storedDataReady) return;
    AsyncStorage.setItem(STORAGE_BILLS, JSON.stringify(manualBills)).catch(() => notify('Daftar tagihan tidak dapat disimpan.', 'error'));
  }, [manualBills, storedDataReady]);

  useEffect(() => {
    if (!storedDataReady) return;
    const shouldRequestPermission =
      billSyncCountRef.current !== null && manualBills.length > billSyncCountRef.current;
    billSyncCountRef.current = manualBills.length;
    billReminderSyncRef.current = billReminderSyncRef.current
      .then(async () => {
        const result = await syncMonthlyBillReminders(manualBills, shouldRequestPermission);
        if (result === 'permission-denied' && shouldRequestPermission) {
          notify('Izin notifikasi belum diberikan. Tagihan tetap tersimpan, tetapi pengingat perangkat belum aktif.', 'error');
        }
      })
      .catch(() => {
        notify('Pengingat tagihan tidak dapat dijadwalkan. Periksa izin notifikasi perangkat.', 'error');
      });
  }, [manualBills, storedDataReady]);

  useEffect(() => {
    if (!storedDataReady) return;
    AsyncStorage.setItem(STORAGE_GOAL, JSON.stringify({
      amount: goalAmountInput,
      days: String(Math.max(0, daysUntilDateKey(goalTargetDate))),
    })).catch(() => notify('Target tujuan tidak dapat disimpan.', 'error'));
  }, [goalAmountInput, goalTargetDate, storedDataReady]);

  useEffect(() => {
    if (!storedDataReady) return;
    if (analyticsTabSaveTimerRef.current) clearTimeout(analyticsTabSaveTimerRef.current);
    analyticsTabSaveTimerRef.current = setTimeout(() => {
      AsyncStorage.setItem(STORAGE_ANALYTICS_TAB, analyticsSection).catch(() => notify('Preferensi tab analitik tidak dapat disimpan.', 'error'));
      analyticsTabSaveTimerRef.current = null;
    }, 150);
    return () => {
      if (analyticsTabSaveTimerRef.current) {
        clearTimeout(analyticsTabSaveTimerRef.current);
        analyticsTabSaveTimerRef.current = null;
      }
    };
  }, [analyticsSection, storedDataReady]);

  useEffect(() => {
    void loadSecurityPreferences();

    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background' || state === 'inactive') {
        bgAtRef.current = Date.now();
        setPrivacyCurtainVisible(true);
      } else if (state === 'active') {
        const elapsed = bgAtRef.current ? (Date.now() - bgAtRef.current) / 1000 : 9999;
        if (savedPinHash && (autoLockSec === 0 || elapsed >= autoLockSec)) setIsLocked(true);
        bgAtRef.current = null;
        setPrivacyCurtainVisible(false);
      }
    });
    return () => sub.remove();
  }, [autoLockSec, savedPinHash]);

  useEffect(() => {
    if (!showIntroSplash && securityReady && isLocked && savedPinHash && biometricEnabled && Platform.OS === 'android') {
      void authenticateWithBiometrics();
    }
  }, [showIntroSplash, securityReady, isLocked, savedPinHash, biometricEnabled]);

  useEffect(() => () => {
    if (reminderCloseTimerRef.current) clearTimeout(reminderCloseTimerRef.current);
    if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
    if (analyticsTabSaveTimerRef.current) clearTimeout(analyticsTabSaveTimerRef.current);
  }, []);

  const balances = useMemo(() => computePocketBalances(pockets, transactions), [pockets, transactions]);
  const netWorth = useMemo(() => computeNetWorth(pockets, transactions), [pockets, transactions]);
  const goalPockets = useMemo(
    () => pockets.filter((pocket) => !pocket.isArchived),
    [pockets]
  );
  const availableGoalPockets = useMemo(
    () => goalPockets.filter((pocket) => !goals.some((goal) => goal.pocketId === pocket.id)),
    [goalPockets, goals]
  );
  const selectedGoalPocket = availableGoalPockets.find((pocket) => pocket.id === selectedGoalPocketId);
  const numericBudget = parseInt(dailyBudget.replace(/[^0-9]/g, ''), 10) || 0;
  const numericMonthlyBudget = parseInt(monthlyBudget.replace(/[^0-9]/g, ''), 10) || 0;
  const manualSavingDraftAmount = Number.parseInt(customSaveInput.replace(/[^0-9]/g, ''), 10) || 0;
  const todayKey = dateKey(new Date());
  const todayExpense = useMemo(
    () => transactions.reduce(
      (total, tx) => total + (tx.type === 'EXPENSE' && tx.date === todayKey && !tx.isZeroSpendMarker ? tx.amount : 0),
      0
    ),
    [transactions, todayKey]
  );
  const hasZeroSpendMarkerToday = useMemo(
    () => transactions.some((tx) => tx.date === todayKey && tx.isZeroSpendMarker),
    [transactions, todayKey]
  );
  const monthlyExpense = useMemo(
    () => transactions.reduce(
      (total, tx) =>
        total + (tx.type === 'EXPENSE' && tx.date.startsWith(todayKey.slice(0, 7)) && !tx.isZeroSpendMarker ? tx.amount : 0),
      0
    ),
    [transactions, todayKey]
  );
  const monthlyBillTotal = useMemo(
    () => manualBills.reduce((total, bill) => total + bill.amount, 0),
    [manualBills]
  );
  const monthlyBudgetUsed = monthlyExpense + monthlyBillTotal;
  const monthlyBudgetRemaining = numericMonthlyBudget - monthlyBudgetUsed;
  const dueBillsToday = useMemo(
    () => manualBills.filter((bill) => bill.dueDay === Number(todayKey.slice(8, 10))),
    [manualBills, todayKey]
  );
  const goalDraftSummary = useMemo(() => {
    const amount = Number.parseInt(goalAmountInput.replace(/[^0-9]/g, ''), 10);
    const days = daysUntilDateKey(goalTargetDate);
    const pocketBalance = Math.max(0, balances[selectedGoalPocketId] ?? 0);
    const remaining = Number.isFinite(amount) && amount > 0
      ? Math.max(0, amount - pocketBalance)
      : 0;
    return {
      amount,
      days,
      pocketBalance,
      remaining,
      dailyTarget: Number.isFinite(amount) && amount > 0 && Number.isInteger(days) && days > 0
        ? Math.ceil(remaining / days)
        : null,
    };
  }, [goalAmountInput, goalTargetDate, selectedGoalPocketId, balances]);
  const calendarCells = useMemo(() => {
    const daysInMonth = new Date(calendarCursor.getFullYear(), calendarCursor.getMonth() + 1, 0).getDate();
    const mondayFirstOffset = (new Date(calendarCursor.getFullYear(), calendarCursor.getMonth(), 1).getDay() + 6) % 7;
    return [
      ...Array.from({ length: mondayFirstOffset }, () => null),
      ...Array.from({ length: daysInMonth }, (_, index) =>
        dateKey(new Date(calendarCursor.getFullYear(), calendarCursor.getMonth(), index + 1))
      ),
    ];
  }, [calendarCursor]);
  const selectedCalendarDate = calendarTarget === 'goal'
    ? goalTargetDate
    : calendarTarget === 'transaction'
    ? txDate
    : null;
  const isCalendarCellDisabled = (cell: string) =>
    (calendarTarget === 'goal' && cell <= todayKey) ||
    (calendarTarget === 'transaction' && cell > todayKey);

  const forecast = useMemo(() => {
    const res = runCashflowForecast(netWorth, transactions, 30, dailySavingSim);
    if (res.dataDaysCount < 14) {
      if (numericBudget > 0) {
        const eff = Math.max(0, numericBudget - dailySavingSim);
        const runway = eff > 0 && netWorth > 0 ? Math.floor(netWorth / eff) : null;
        return {
          ...res,
          avgDailyExpense: numericBudget,
          medianBurnRate: eff,
          runwayDaysMedian: runway,
          runwayDaysConservative: eff > 0 && netWorth > 0 ? Math.floor(netWorth / (eff * 1.2)) : null,
        };
      }
      return {
        ...res,
        avgDailyExpense: 0,
        medianBurnRate: 0,
        runwayDaysMedian: null,
        runwayDaysConservative: null,
        points: [],
      };
    }
    return res;
  }, [netWorth, transactions, dailySavingSim, numericBudget]);
  const hasForecastSummary = netWorth > 0 && forecast.avgDailyExpense > 0;
  const monthChartContext = useMemo(() => {
    const [year, month] = todayKey.split('-').map(Number);
    const daysInMonth = new Date(year, month, 0).getDate();
    const currentDay = Number(todayKey.slice(8, 10));
    const monthPrefix = todayKey.slice(0, 7);
    const dailyChanges = new Map<number, number>();
    let totalMonthChange = 0;

    transactions.forEach((transaction) => {
      if (
        transaction.date.slice(0, 7) !== monthPrefix ||
        transaction.date > todayKey ||
        transaction.isZeroSpendMarker
      ) return;
      const day = Number(transaction.date.slice(8, 10));
      const change = transaction.type === 'INCOME'
        ? transaction.amount
        : transaction.type === 'EXPENSE'
        ? -transaction.amount
        : transaction.type === 'ADJUSTMENT'
        ? transaction.amount
        : -(transaction.adminFee ?? 0);
      dailyChanges.set(day, (dailyChanges.get(day) ?? 0) + change);
      totalMonthChange += change;
    });

    let balance = netWorth - totalMonthChange;
    const historicalPoints = Array.from({ length: currentDay }, (_, index) => {
      const day = index + 1;
      balance += dailyChanges.get(day) ?? 0;
      return {
        day,
        date: dateKey(new Date(year, month - 1, day)),
        balance: Math.round(balance),
      };
    });

    return {
      historicalPoints,
      daysInMonth,
      currentDay,
      monthLabel: new Date(year, month - 1, 1).toLocaleDateString('id-ID', {
        month: 'long',
        year: 'numeric',
      }),
    };
  }, [netWorth, transactions, todayKey]);
  const monthEndForecastPoints = useMemo(() => {
    const daysRemaining = monthChartContext.daysInMonth - monthChartContext.currentDay;
    if (daysRemaining <= 0 || !hasForecastSummary) return [];

    if (forecast.dataDaysCount >= 14) {
      return runCashflowForecast(netWorth, transactions, daysRemaining, dailySavingSim).points;
    }

    const dailyBurn = Math.max(0, forecast.medianBurnRate);
    const higherDailyBurn = Math.max(dailyBurn, forecast.upperBurnRate, dailyBurn * 1.2);
    return Array.from({ length: daysRemaining }, (_, index) => {
      const dayOffset = index + 1;
      const date = dateKey(new Date(
        Number(todayKey.slice(0, 4)),
        Number(todayKey.slice(5, 7)) - 1,
        monthChartContext.currentDay + dayOffset
      ));
      const predictedBalance = Math.round(netWorth - dailyBurn * dayOffset);
      return {
        dayOffset,
        date,
        predictedBalance,
        lowerBound: Math.round(netWorth - higherDailyBurn * dayOffset),
        upperBound: predictedBalance,
      };
    });
  }, [
    dailySavingSim,
    forecast.dataDaysCount,
    forecast.medianBurnRate,
    forecast.upperBurnRate,
    hasForecastSummary,
    monthChartContext.currentDay,
    monthChartContext.daysInMonth,
    netWorth,
    todayKey,
    transactions,
  ]);
  const categories = txType === 'INCOME' ? incomeCategories : expenseCategories;
  const categoryManagementCategories = categoryManagementType === 'INCOME'
    ? incomeCategories
    : expenseCategories;

  const predictedCategory = useMemo(
    () => txType === 'TRANSFER'
      ? 'Transfer Antar Akun'
      : txCategoryOverride ?? autoCategorize(txNote || txType, txType),
    [txCategoryOverride, txNote, txType]
  );

  const categoryBreakdown = useMemo(() => {
    const map: Record<string, number> = {};
    transactions.forEach((tx) => {
      if (tx.type === categoryAnalysisType && !tx.isZeroSpendMarker) {
        map[tx.category] = (map[tx.category] ?? 0) + tx.amount;
      }
    });
    return Object.entries(map).sort((a, b) => b[1] - a[1]);
  }, [transactions, categoryAnalysisType]);

  const totalCategoryAmount = useMemo(
    () => categoryBreakdown.reduce((sum, [, val]) => sum + val, 0),
    [categoryBreakdown]
  );

  const filteredTransactions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const now = new Date();
    const currentYearPrefix = todayKey.slice(0, 4);
    const currentMonthPrefix = todayKey.slice(0, 7);
    const startOfWeek = new Date(now);
    const day = startOfWeek.getDay();
    const diffToMonday = day === 0 ? -6 : 1 - day;
    startOfWeek.setDate(now.getDate() + diffToMonday);
    const weekStr = dateKey(startOfWeek);

    return transactions.filter((tx) => {
      if (periodFilter === 'WEEK' && tx.date < weekStr) return false;
      if (periodFilter === 'MONTH' && !tx.date.startsWith(currentMonthPrefix)) return false;
      if (periodFilter === 'YEAR' && !tx.date.startsWith(currentYearPrefix)) return false;
      if (periodFilter === 'CUSTOM') {
        if (rangeStart.trim() && tx.date < rangeStart.trim()) return false;
        if (rangeEnd.trim() && tx.date > rangeEnd.trim()) return false;
      }
      if (pocketFilter !== 'ALL' && tx.pocketId !== pocketFilter && tx.toPocketId !== pocketFilter) {
        return false;
      }
      if (!q) return true;
      return (
        displayTransactionNote(tx).toLowerCase().includes(q) ||
        tx.category.toLowerCase().includes(q) ||
        tx.date.includes(q)
      );
    });
  }, [transactions, searchQuery, periodFilter, pocketFilter, rangeStart, rangeEnd, todayKey]);

  const notify = (msg: string, tone: ToastTone = 'success') => {
    if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
    setStatusMsg(msg);
    setStatusTone(tone);
    statusTimerRef.current = setTimeout(() => {
      setStatusMsg('');
      statusTimerRef.current = null;
    }, 3200);
  };

  const checkForUpdates = async () => {
if (isCheckingUpdate) return;
const nativeCode = Number(Application?.nativeBuildVersion ?? 0);
const configCode = Number(Constants?.expoConfig?.android?.versionCode ?? 0);
const currentCode = nativeCode > 0 ? nativeCode : (Number.isFinite(configCode) ? configCode : 0);

if (!REMOTE_VERSION_URL.trim()) {
  setAvailableUpdateVersion(null);
  if (typeof setUpdateDownloadUrl === "function") setUpdateDownloadUrl(null);
  setUpdateCheckStatus("Pemeriksaan online belum dikonfigurasi. DanaLoka tetap dapat digunakan offline.");
  setShowSettingsModal(false);
  setShowUpdateGuide(true);
  return;
}

setIsCheckingUpdate(true);
const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), 8000);
try {
  const res = await fetch(`${REMOTE_VERSION_URL}?t=${Date.now()}`, {
    signal: controller.signal,
    });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const rawText = await res.text();
  const cleanText = rawText.replace(/^\uFEFF/, "").trim();
  const data = JSON.parse(cleanText);
  const latestCode = Number(data?.versionCode ?? 0);
  if (latestCode > currentCode && data?.downloadUrl) {
    setAvailableUpdateVersion(String(data?.versionName ?? `code ${latestCode}`));
    if (typeof setUpdateDownloadUrl === "function") setUpdateDownloadUrl(String(data.downloadUrl));
    setUpdateCheckStatus(String(data?.notes || "Versi APK baru tersedia."));
  } else {
    setAvailableUpdateVersion(null);
    if (typeof setUpdateDownloadUrl === "function") setUpdateDownloadUrl(null);
    setUpdateCheckStatus("Aplikasi sudah di versi terbaru.");
  }
} catch (err) {
  const detail = err instanceof Error ? err.message : String(err);
  setAvailableUpdateVersion(null);
  if (typeof setUpdateDownloadUrl === "function") setUpdateDownloadUrl(null);
  setUpdateCheckStatus(`Gagal memeriksa pembaruan: ${detail}`);
} finally {
  clearTimeout(timer);
  setIsCheckingUpdate(false);
  setShowSettingsModal(false);
  setShowUpdateGuide(true);
}
};;

  useEffect(() => {
    if (availableGoalPockets.length === 0) {
      if (selectedGoalPocketId) setSelectedGoalPocketId('');
      return;
    }
    if (!availableGoalPockets.some((pocket) => pocket.id === selectedGoalPocketId)) {
      setSelectedGoalPocketId(availableGoalPockets[0].id);
    }
  }, [availableGoalPockets, selectedGoalPocketId]);

  useEffect(() => {
    if (!storedDataReady || Platform.OS !== 'web' || dueBillsToday.length === 0) return;
    const noticeKey = `${todayKey}:${dueBillsToday.map((bill) => bill.id).join(',')}`;
    if (dueBillNoticeKeyRef.current === noticeKey) return;
    dueBillNoticeKeyRef.current = noticeKey;
    notify(`Tagihan jatuh tempo hari ini: ${dueBillsToday.map((bill) => bill.name).join(', ')}.`, 'warning');
  }, [dueBillsToday, storedDataReady, todayKey]);

  useEffect(() => {
    if (!categoryLoadError) return;
    notify('Daftar kategori tersimpan tidak dapat dibaca; kategori bawaan dimuat.', 'error');
    setCategoryLoadError(false);
  }, [categoryLoadError]);

  const persistCategoryList = async (
    type: 'EXPENSE' | 'INCOME',
    nextCategories: string[]
  ) => {
    try {
      const storageKey = type === 'INCOME' ? STORAGE_INCOME_CATEGORIES : STORAGE_CATEGORIES;
      await AsyncStorage.setItem(storageKey, JSON.stringify(nextCategories));
      if (type === 'INCOME') setIncomeCategories(nextCategories);
      else setExpenseCategories(nextCategories);
      return true;
    } catch {
      notify('Kategori tidak dapat disimpan. Periksa penyimpanan perangkat lalu coba lagi.', 'error');
      return false;
    }
  };

  const handleRenameCategory = async (previousName: string) => {
    const clean = editCategoryName.trim();
    const categoryList = categoryManagementCategories;
    if (!clean) {
      notify('Nama kategori tidak boleh kosong.', 'error');
      return;
    }
    if (categoryList.some((category) => category.toLowerCase() === clean.toLowerCase() && category.toLowerCase() !== previousName.toLowerCase())) {
      notify('Nama kategori tersebut sudah digunakan.', 'error');
      return;
    }
    const nextCategories = categoryList.map((category) => category === previousName ? clean : category);
    if (!(await persistCategoryList(categoryManagementType, nextCategories))) return;
    setTransactions((current) => current.map((transaction) =>
      transaction.type === categoryManagementType && transaction.category === previousName
        ? { ...transaction, category: clean as TransactionCategory }
        : transaction
    ));
    if (txType === categoryManagementType && typeof txCategoryOverride === 'string' && txCategoryOverride.toLowerCase() === previousName.toLowerCase()) {
      setTxCategoryOverride(clean as TransactionCategory);
    }
    if (txType === categoryManagementType && txCustomCategory.toLowerCase() === previousName.toLowerCase()) {
      setTxCustomCategory(clean);
    }
    setEditingCategory(null);
    setEditCategoryName('');
    notify(`Kategori diubah menjadi "${clean}".`);
  };

  const handleAddCategory = async () => {
    const clean = newCatName.trim();
    const categoryList = categoryManagementCategories;
    if (!clean) {
      notify('Masukkan nama kategori.', 'error');
      return;
    }

    const existing = categoryList.find((category) => category.toLowerCase() === clean.toLowerCase());
    if (existing) {
      if (returnToTxAfterCategoryManager && txType === categoryManagementType) {
        setTxCategoryOverride(existing as TransactionCategory);
        setTxCustomCategory('');
        setShowTxCustomCategory(false);
        setShowTxCategoryOptions(false);
      }
      setPendingCategoryDelete(null);
      setNewCatName('');
      notify(returnToTxAfterCategoryManager && txType === categoryManagementType
        ? `Kategori "${existing}" sudah ada dan dipilih.`
        : `Kategori "${existing}" sudah ada.`);
      return;
    }

    const nextCategories = [...categoryList, clean];
    if (!(await persistCategoryList(categoryManagementType, nextCategories))) return;
    if (returnToTxAfterCategoryManager && txType === categoryManagementType) {
      setTxCategoryOverride(clean as TransactionCategory);
      setTxCustomCategory('');
      setShowTxCustomCategory(false);
      setShowTxCategoryOptions(false);
    }
    setPendingCategoryDelete(null);
    setNewCatName('');
    notify(`Kategori "${clean}" ditambahkan dan dipilih.`);
  };

  const handleConfirmDeleteCategory = async (category: string) => {
    const categoryKey = category.toLowerCase();
    const categoryList = categoryManagementCategories;
    const nextCategories = categoryList.filter((item) => item.toLowerCase() !== categoryKey);
    if (nextCategories.length === categoryList.length) {
      setPendingCategoryDelete(null);
      return;
    }
    if (!(await persistCategoryList(categoryManagementType, nextCategories))) return;

    const removesDraftCategory = txType === categoryManagementType && [txCategoryOverride, txCustomCategory]
      .some((value) => typeof value === 'string' && value.toLowerCase() === categoryKey);
    if (removesDraftCategory) {
      setTxCategoryOverride(nextCategories[0] ? nextCategories[0] as TransactionCategory : null);
      setTxCustomCategory('');
      setShowTxCustomCategory(false);
      setShowTxCategoryOptions(false);
    }
    setPendingCategoryDelete(null);
    notify(`Kategori "${category}" dihapus.`);
  };

  const openPinSettings = () => {
    setCurrentPinInput('');
    setNewPinInput('');
    setPinSetupError('');
    setPinChangeVerified(!savedPinHash);
    setShowPinSetupModal(true);
  };

  const verifyCurrentPin = () => {
    if (hashPinLocal(currentPinInput) !== savedPinHash) {
      setPinSetupError('PIN lama tidak sesuai. Perubahan PIN dibatalkan.');
      return;
    }
    setPinChangeVerified(true);
    setCurrentPinInput('');
    setPinSetupError('');
  };

  const movePocketToIndex = (pocketId: string, targetIndex: number) => {
    const current = pocketsRef.current;
    const sourceIndex = current.findIndex((pocket) => pocket.id === pocketId);
    const boundedTarget = Math.max(0, Math.min(targetIndex, current.length - 1));
    if (sourceIndex < 0 || sourceIndex === boundedTarget) return;

    const reordered = [...current];
    const [pocket] = reordered.splice(sourceIndex, 1);
    reordered.splice(boundedTarget, 0, pocket);
    pocketsRef.current = reordered;
    setPockets(reordered);
  };

  const movePocket = (pocketId: string, direction: -1 | 1) => {
    const sourceIndex = pocketsRef.current.findIndex((pocket) => pocket.id === pocketId);
    if (sourceIndex >= 0) movePocketToIndex(pocketId, sourceIndex + direction);
  };

  const finishPocketDrag = () => {
    dragPocketIdRef.current = null;
    setDraggingPocketId(null);
  };

  const pocketDragPanResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponderCapture: () =>
          Platform.OS !== 'web' && dragPocketIdRef.current !== null,
        onPanResponderMove: (_event, gestureState) => {
          const pocketId = dragPocketIdRef.current;
          if (!pocketId) return;
          const offset = Math.round(gestureState.dx / 204);
          movePocketToIndex(pocketId, dragStartIndexRef.current + offset);
        },
        onPanResponderRelease: finishPocketDrag,
        onPanResponderTerminate: finishPocketDrag,
        onPanResponderTerminationRequest: () => false,
        onShouldBlockNativeResponder: () => true,
      }),
    [],
  );

  const openCalendar = (target: 'start' | 'end' | 'goal' | 'transaction') => {
    const currentValue = target === 'start'
      ? rangeStart
      : target === 'end'
      ? rangeEnd
      : target === 'goal'
      ? goalTargetDate
      : txDate;
    const initialDate = /^\d{4}-\d{2}-\d{2}$/.test(currentValue) ? parseDateKey(currentValue) : new Date();
    setCalendarTarget(target);
    setCalendarCursor(new Date(initialDate.getFullYear(), initialDate.getMonth(), 1));
    setShowCalendarModal(true);
  };

  const selectCalendarDate = (selected: string) => {
    if (calendarTarget === 'goal') {
      setGoalTargetDate(selected);
      setShowCalendarModal(false);
      return;
    }
    if (calendarTarget === 'transaction') {
      setTxDate(selected);
      setShowCalendarModal(false);
      return;
    }
    if (calendarTarget === 'start') {
      setRangeStart(selected);
      if (rangeEnd && rangeEnd < selected) setRangeEnd('');
    } else {
      if (rangeStart && selected < rangeStart) {
        setRangeStart(selected);
        setRangeEnd(rangeStart);
      } else {
        setRangeEnd(selected);
      }
    }
    setPeriodFilter('CUSTOM');
    setShowCalendarModal(false);
  };

  const handleSaveDailyBudget = () => {
    const value = dailyBudgetDraft.replace(/[^0-9]/g, '');
    const clean = Number.parseInt(value, 10) > 0 ? value : '';
    setDailyBudget(clean);
    setDailyBudgetDraft(clean);
    setIsEditingBudget(false);
    notify(clean ? `Budget harian disimpan: ${formatRp(Number.parseInt(clean, 10))}` : 'Budget harian dikosongkan.');
  };

  const handleSaveMonthlyBudget = () => {
    const value = monthlyBudgetDraft.replace(/[^0-9]/g, '');
    const clean = Number.parseInt(value, 10) > 0 ? value : '';
    setMonthlyBudget(clean);
    setMonthlyBudgetDraft(clean);
    setIsEditingMonthlyBudget(false);
    notify(clean ? `Budget bulanan disimpan: ${formatRp(Number.parseInt(clean, 10))}` : 'Budget bulanan dikosongkan.');
  };

  const handleAddGoal = () => {
    const name = goalNameInput.trim();
    const targetAmount = Number.parseInt(goalAmountInput.replace(/[^0-9]/g, ''), 10);
    const daysRemaining = daysUntilDateKey(goalTargetDate);
    const pocket = availableGoalPockets.find((item) => item.id === selectedGoalPocketId);
    if (!name || !Number.isFinite(targetAmount) || targetAmount <= 0 || !Number.isInteger(daysRemaining) || daysRemaining <= 0) {
      notify('Isi nama target, nominal positif, dan tanggal target di masa depan.', 'error');
      return;
    }
    if (!pocket) {
      notify('Pilih sumber dana untuk melacak target.', 'error');
      return;
    }

    setGoals((current) => [
      ...current,
      {
        id: `goal-${Date.now()}`,
        name,
        targetAmount,
        pocketId: pocket.id,
        targetDate: goalTargetDate,
      },
    ]);
    setGoalNameInput('');
    setGoalAmountInput('');
    setIsGoalFormExpanded(false);
    notify(`Target "${name}" disimpan dan terhubung ke ${pocket.name}.`);
  };

  const handleConfirmDeleteGoal = () => {
    const goal = goals.find((item) => item.id === pendingGoalDeleteId);
    if (!goal) return;
    setGoals((current) => current.filter((item) => item.id !== goal.id));
    setPendingGoalDeleteId(null);
    notify(`Target "${goal.name}" dihapus. Sumber dana dan saldonya tidak berubah.`);
  };

  const getPocketDeleteBlockReason = (pocketId: string) => {
    if (pockets.filter((pocket) => !pocket.isArchived).length <= 1) {
      return 'Sumber Dana terakhir tidak dapat dihapus. Tambahkan sumber dana lain terlebih dahulu.';
    }
    if (transactions.some((transaction) => transaction.pocketId === pocketId || transaction.toPocketId === pocketId)) {
      return 'Sumber Dana ini memiliki riwayat transaksi, jadi tidak dapat dihapus agar catatan tetap utuh.';
    }
    if (goals.some((goal) => goal.pocketId === pocketId)) {
      return 'Sumber Dana ini masih digunakan untuk melacak target. Hapus targetnya terlebih dahulu.';
    }
    return null;
  };

  const requestPocketDelete = (pocketId: string) => {
    const reason = getPocketDeleteBlockReason(pocketId);
    if (reason) {
      notify(reason, 'error');
      return;
    }
    setPendingPocketDeleteId(pocketId);
  };

  const handleConfirmDeletePocket = () => {
    const pocket = pockets.find((item) => item.id === pendingPocketDeleteId);
    if (!pocket) {
      setPendingPocketDeleteId(null);
      return;
    }
    const reason = getPocketDeleteBlockReason(pocket.id);
    if (reason) {
      setPendingPocketDeleteId(null);
      notify(reason, 'error');
      return;
    }
    const fallbackPocketId = pockets.find((item) => item.id !== pocket.id && !item.isArchived)?.id;
    setPockets((current) => current.filter((item) => item.id !== pocket.id));
    if (txPocketId === pocket.id && fallbackPocketId) setTxPocketId(fallbackPocketId);
    if (txToPocketId === pocket.id && fallbackPocketId) setTxToPocketId(fallbackPocketId);
    setPendingPocketDeleteId(null);
    notify(`Sumber Dana "${pocket.name}" dihapus.`);
  };

  const addManualBill = () => {
    const name = billNameInput.trim();
    const amount = Number.parseInt(billAmountInput.replace(/[^0-9]/g, ''), 10);
    const dueDay = Number.parseInt(billDueDayInput.replace(/[^0-9]/g, ''), 10);
    if (!name || !Number.isFinite(amount) || amount <= 0 || !Number.isInteger(dueDay) || dueDay < 1 || dueDay > 31) {
      notify('Isi nama tagihan, nominal positif, dan tanggal jatuh tempo 1–31.', 'error');
      return;
    }
    setManualBills((current) => [...current, { id: `bill-${Date.now()}`, name, amount, dueDay }]);
    setBillNameInput('');
    setBillAmountInput('');
    setBillDueDayInput('');
    setIsBillFormExpanded(false);
    const nextMonthlyUse = monthlyBudgetUsed + amount;
    if (numericMonthlyBudget > 0 && monthlyBudgetUsed <= numericMonthlyBudget && nextMonthlyUse > numericMonthlyBudget) {
      const warning = `Pengeluaran dan tagihan terencana melewati budget bulanan sebesar ${formatRp(nextMonthlyUse - numericMonthlyBudget)}.`;
      notify(warning, 'warning');
      void sendBudgetExceededNotification(warning).catch(() =>
        notify('Peringatan budget tidak dapat dikirim sebagai notifikasi.', 'error')
      );
    } else {
      notify(`Tagihan "${name}" ditambahkan ke perencana.`);
    }
  };

  const handleCompleteOnboarding = async (skip: boolean) => {
    if (!skip) {
      const bankVal = parseInt(obBank.replace(/[^0-9]/g, ''), 10) || 0;
      const ewalletVal = parseInt(obEwallet.replace(/[^0-9]/g, ''), 10) || 0;
      const cashVal = parseInt(obCash.replace(/[^0-9]/g, ''), 10) || 0;
      const budgetClean = obBudget.replace(/[^0-9]/g, '');

      setPockets([
        { ...ZERO_POCKETS[0], initialBalance: bankVal },
        { ...ZERO_POCKETS[1], initialBalance: ewalletVal },
        { ...ZERO_POCKETS[2], initialBalance: cashVal },
      ]);
      setDailyBudget(budgetClean);
      setDailyBudgetDraft(budgetClean);
      notify('Saldo awal & budget harian berhasil disimpan.');
    } else {
      notify('Saldo awal Rp 0. Anda bisa mengaturnya kapan saja di Beranda atau Analitik.');
    }
    await AsyncStorage.setItem(STORAGE_ONBOARDED, 'true');
    setShowOnboarding(false);
  };

  const openEditTx = (tx: Transaction) => {
    setEditingTxId(tx.id);
    setTxType(tx.type);
    setTxAmount(formatDigits(String(Math.abs(tx.amount))));
    setTxAdminFee(tx.adminFee ? formatDigits(String(tx.adminFee)) : '');
    setTxNote(displayTransactionNote(tx));
    setTxDate(tx.date);
    setTxCategoryOverride(
      tx.type === 'TRANSFER' ? 'Transfer Antar Akun' as TransactionCategory : tx.category
    );
    setTxCustomCategory('');
    setShowTxCustomCategory(false);
    setShowTxCategoryOptions(false);
    setTxPocketId(tx.pocketId);
    const alternatePocketId = pockets.find((p) => p.id !== tx.pocketId)?.id;
    setTxToPocketId(
      tx.toPocketId && tx.toPocketId !== tx.pocketId
        ? tx.toPocketId
        : alternatePocketId ?? pockets[0]?.id
    );
    setShowTxModal(true);
  };

  const openQuickTx = (type: TransactionType) => {
    setEditingTxId(null);
    setTxType(type);
    setTxCategoryOverride(type === 'TRANSFER' ? 'Transfer Antar Akun' as TransactionCategory : null);
    setTxCustomCategory('');
    setShowTxCustomCategory(false);
    setShowTxCategoryOptions(false);
    setTxAmount('');
    setTxAdminFee('');
    setTxNote('');
    setTxDate(dateKey(new Date()));
    if (type === 'TRANSFER') {
      setTxToPocketId(pockets.find((p) => p.id !== txPocketId)?.id ?? txPocketId);
    }
    setShowTxModal(true);
  };

  const handleSourcePocketSelect = (pocketId: string) => {
    setTxPocketId(pocketId);
    if (txType === 'TRANSFER' && txToPocketId === pocketId) {
      setTxToPocketId(pockets.find((p) => p.id !== pocketId)?.id ?? pocketId);
    }
  };

  const handleAddTransaction = () => {
    const amt = parseInt(txAmount.replace(/[^0-9]/g, ''), 10);
    if (!amt || amt <= 0) {
      notify('Masukkan nominal yang valid (> 0).', 'error');
      return;
    }
    if (txType === 'TRANSFER' && txPocketId === txToPocketId) {
      notify('Sumber Dana asal dan tujuan tidak boleh sama.', 'error');
      return;
    }
    const today = dateKey(new Date());
    if (txDate > today) {
      notify('Tanggal transaksi tidak boleh di masa depan.', 'error');
      return;
    }
    const fee = txType === 'TRANSFER' ? parseInt(txAdminFee.replace(/[^0-9]/g, ''), 10) || 0 : 0;
    const newTx: Transaction = {
      id: `tx-${Date.now()}`,
      date: txDate,
      type: txType,
      amount: amt,
      pocketId: txPocketId,
      toPocketId: txType === 'TRANSFER' ? txToPocketId : undefined,
      adminFee: fee,
      category: txType === 'TRANSFER'
        ? 'Transfer Antar Akun' as TransactionCategory
        : predictedCategory as TransactionCategory,
      note: txNote.trim() || (txType === 'TRANSFER' ? 'Pindah antar akun' : txType),
      createdAt: new Date().toISOString(),
    };
    const transactionsWithoutEdited = editingTxId
      ? transactions.filter((transaction) => transaction.id !== editingTxId)
      : transactions;
    const baseTodayExpense = transactionsWithoutEdited.reduce(
      (total, transaction) =>
        total + (transaction.type === 'EXPENSE' && transaction.date === today && !transaction.isZeroSpendMarker ? transaction.amount : 0),
      0
    );
    const baseMonthlyExpense = transactionsWithoutEdited.reduce(
      (total, transaction) =>
        total + (transaction.type === 'EXPENSE' && transaction.date.startsWith(today.slice(0, 7)) && !transaction.isZeroSpendMarker ? transaction.amount : 0),
      0
    ) + monthlyBillTotal;
    const nextTodayExpense = baseTodayExpense + (newTx.type === 'EXPENSE' ? newTx.amount : 0);
    const nextMonthlyExpense = baseMonthlyExpense + (newTx.type === 'EXPENSE' ? newTx.amount : 0);
    const budgetWarnings: string[] = [];
    if (newTx.type === 'EXPENSE' && newTx.date === today && numericBudget > 0 && baseTodayExpense <= numericBudget && nextTodayExpense > numericBudget) {
      budgetWarnings.push(`Pengeluaran hari ini melewati budget harian sebesar ${formatRp(nextTodayExpense - numericBudget)}`);
    }
    if (newTx.type === 'EXPENSE' && newTx.date === today && numericMonthlyBudget > 0 && baseMonthlyExpense <= numericMonthlyBudget && nextMonthlyExpense > numericMonthlyBudget) {
      budgetWarnings.push(`Pengeluaran dan tagihan terencana bulan ini melewati budget bulanan sebesar ${formatRp(nextMonthlyExpense - numericMonthlyBudget)}`);
    }
    setTransactions((prev) => {
      const withoutZeroMarker = newTx.type === 'EXPENSE'
        ? prev.filter((transaction) => !(transaction.isZeroSpendMarker && transaction.date === newTx.date))
        : prev;
      return editingTxId
        ? withoutZeroMarker.map((transaction) => transaction.id === editingTxId ? { ...newTx, id: editingTxId } : transaction)
        : [newTx, ...withoutZeroMarker];
    });
    if (editingTxId) setEditingTxId(null);
    setShowTxModal(false);
    if (budgetWarnings.length > 0) {
      const warning = budgetWarnings.join('. ') + '.';
      notify(warning, 'warning');
      void sendBudgetExceededNotification(warning).catch(() =>
        notify(`${warning} Notifikasi perangkat gagal dikirim.`, 'warning')
      );
    } else {
      notify(`Tercatat: ${formatRp(amt)} (${newTx.type === 'TRANSFER' ? 'Pindah antar akun' : newTx.category})`);
    }
  };

  const handleDeleteTransaction = (id: string) => {
    setTransactions((prev) => prev.filter((tx) => tx.id !== id));
    notify('Transaksi dihapus.');
  };

  const handleZeroSpendToday = () => {
    if (todayExpense > 0 || hasZeroSpendMarkerToday) return;
    const today = dateKey(new Date());
    const marker: Transaction = {
      id: `zero-${Date.now()}`,
      date: today,
      type: 'EXPENSE',
      amount: 0,
      pocketId: pockets[0]?.id ?? 'pocket-bank',
      category: 'Konsumsi & Harian',
      note: 'Tidak ada pengeluaran hari ini',
      isZeroSpendMarker: true,
      createdAt: new Date().toISOString(),
    };
    setTransactions((prev) => [marker, ...prev]);
    notify('Tidak ada pengeluaran hari ini dicatat.');
  };

  const handleAddPocket = () => {
    if (!newPocketName.trim()) {
      notify('Nama sumber dana tidak boleh kosong.', 'error');
      return;
    }
    const initBal = parseInt(newPocketBalance.replace(/[^0-9]/g, ''), 10) || 0;
    const usedColors = new Set(pocketsRef.current.map((pocket) => pocket.color));
    const color = POCKET_CARD_COLORS.find((option) => !usedColors.has(option))
      ?? POCKET_CARD_COLORS[pocketsRef.current.length % POCKET_CARD_COLORS.length];
    const p: Pocket = {
      id: `pocket-${Date.now()}`,
      name: newPocketName.trim(),
      type: newPocketType,
      initialBalance: initBal,
      color,
      createdAt: new Date().toISOString(),
    };
    setPockets((prev) => [...prev, p]);
    if (analyticsSection === 'goals' && newPocketType === 'SAVINGS') {
      setSelectedGoalPocketId(p.id);
    }
    setNewPocketName('');
    setNewPocketBalance('');
    setShowAddPocketModal(false);
    notify('Sumber Dana "' + p.name + '" ditambahkan.');
  };

  const handleSaveRename = (id: string) => {
    if (!renameText.trim()) {
      setPocketEditorError('Nama sumber dana tidak boleh kosong.');
      return;
    }
    setPockets((prev) => prev.map((p) => (p.id === id ? { ...p, name: renameText.trim() } : p)));
    setEditingPocketId(null);
    setRenameText('');
    setPocketEditorError('');
    Keyboard.dismiss();
    notify('Nama sumber dana diperbarui.');
  };

  const handleSaveReconcile = (id: string) => {
    const actual = parseInt(reconcileActualText.replace(/[^0-9]/g, ''), 10);
    if (isNaN(actual)) {
      setPocketEditorError('Masukkan saldo aktual yang valid.');
      return;
    }
    const current = balances[id] ?? 0;
    const diff = actual - current;
    if (diff === 0) {
      closePocketEditor();
      notify('Saldo sudah cocok.');
      return;
    }
    const today = dateKey(new Date());
    const adjTx: Transaction = {
      id: `adj-${Date.now()}`,
      date: today,
      type: 'ADJUSTMENT',
      amount: diff,
      pocketId: id,
      category: 'Penyesuaian Saldo',
      note: 'Rekonsiliasi saldo',
      createdAt: new Date().toISOString(),
    };
    setTransactions((prev) => [adjTx, ...prev]);
    setReconcileActualText('');
    closePocketEditor();
    notify('Saldo disesuaikan ke ' + formatRp(actual) + '.');
  };

  const closePocketEditor = () => {
    Keyboard.dismiss();
    setEditingPocketId(null);
    setReconcilePocketId(null);
    setPocketEditorError('');
    if (returnToPocketManagerAfterEdit) {
      setReturnToPocketManagerAfterEdit(false);
      setShowPocketManagerModal(true);
    }
  };

  const handleSelectPocketColor = (pocketId: string, color: string) => {
    setPockets((current) =>
      current.map((pocket) => pocket.id === pocketId ? { ...pocket, color } : pocket)
    );
    setColorPickerPocketId(null);
    notify('Warna sumber dana diperbarui.');
  };

  const updateReminderTime = (value: string) => {
    setReminderTime(value);
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
    if (match) {
      setReminderHour(Number(match[1]));
      setReminderMinute(Number(match[2]));
    }
  };

  const closeReminderModal = () => {
    reminderSaveAttemptRef.current += 1;
    if (reminderCloseTimerRef.current) {
      clearTimeout(reminderCloseTimerRef.current);
      reminderCloseTimerRef.current = null;
    }
    setShowNotifModal(false);
  };

  const applyReminderSchedule = async (timeStr: string, turnOn: boolean): Promise<boolean> => {
    if (reminderCloseTimerRef.current) { clearTimeout(reminderCloseTimerRef.current); reminderCloseTimerRef.current = null; }
    if (!turnOn) {
      reminderSaveAttemptRef.current += 1;
      await cancelReminders();
      setReminderOn(false);
      notify('Pengingat harian dinonaktifkan.');
      return false;
    }
    const parts = timeStr.split(':');
    const parsedHour = parseInt(parts[0], 10);
    const parsedMinute = parseInt(parts[1], 10);
    const h = Math.min(23, Math.max(0, Number.isNaN(parsedHour) ? 20 : parsedHour));
    const m = Math.min(59, Math.max(0, Number.isNaN(parsedMinute) ? 30 : parsedMinute));
    const normalized = pad2(h) + ':' + pad2(m);
    const ok = await scheduleDailyReminder(h, m);
    if (ok) {
      setReminderHour(h);
      setReminderMinute(m);
      setReminderTime(normalized);
      setReminderOn(true);
      notify('Pengingat harian aktif pukul ' + normalized + '.');
      return true;
    } else {
      notify('Izin notifikasi ditolak perangkat.', 'error');
      return false;
    }
  };

  const handleRestore = async () => {
    try {
      const data = await restoreBackupJson();
      if (!data) return;
      setPockets(normalizePocketColors(data.pockets));
      setTransactions(data.transactions);
      notify('Restore berhasil: ' + data.pockets.length + ' sumber dana, ' + data.transactions.length + ' transaksi.');
    } catch (e: any) {
      notify('Gagal restore: ' + (e?.message ?? 'File tidak valid'), 'error');
    }
  };

  const handleResetAllData = async () => {
    try {
      await cancelAllDanaLokaReminders();
      await AsyncStorage.multiRemove([
        STORAGE_POCKETS,
        STORAGE_TXS,
        STORAGE_BUDGET,
        STORAGE_ONBOARDED,
        STORAGE_REMINDER,
        STORAGE_CATEGORIES,
        STORAGE_INCOME_CATEGORIES,
        STORAGE_OWNER_NAME,
        STORAGE_BILLS,
        STORAGE_GOAL,
        STORAGE_GOALS,
        STORAGE_ANALYTICS_TAB,
        STORAGE_UPDATE_BANNER_DISMISSED,
        STORAGE_MONTHLY_BUDGET,
        '@danaloka_pin_hash_v1',
        '@danaloka_bio_v1',
        '@danaloka_autolock_v1',
      ]);
    } catch {
      setResetError('Reset belum berhasil sepenuhnya. Periksa penyimpanan perangkat lalu coba lagi.');
      return;
    }

    setPockets(ZERO_POCKETS);
    setTransactions([]);
    setExpenseCategories([...DEFAULT_EXPENSE_CATEGORIES]);
    setIncomeCategories([...DEFAULT_INCOME_CATEGORIES]);
    setCategoryManagementType('EXPENSE');
    setCategoryAnalysisType('EXPENSE');
    setNewCatName('');
    setPendingCategoryDelete(null);
    setDailyBudget('');
    setDailyBudgetDraft('');
    setMonthlyBudget('');
    setMonthlyBudgetDraft('');
    setIsEditingBudget(false);
    setIsEditingMonthlyBudget(false);
    setDailySavingSim(0);
    setCustomSaveInput('');
    setShowSavingsSimulationModal(false);
    setOwnerName('');
    setOwnerNameDraft('');
    setManualBills([]);
    setIsBillsPlannerExpanded(false);
    setGoals([]);
    setIsGoalFormExpanded(false);
    setGoalNameInput('');
    setGoalAmountInput('');
    setGoalTargetDate(dateKeyAfterDays(30));
    setSelectedGoalPocketId('');
    setShowGoalPocketDropdown(false);
    setPendingGoalDeleteId(null);
    setPendingPocketDeleteId(null);
    setAnalyticsSection('summary');
    setShowUpdateBanner(true);
    setShowPrivacyModal(false);
    setShowResetConfirmModal(false);
    setShowPocketManagerModal(false);
    setShowForecastChartModal(false);
    setIsBillFormExpanded(false);
    setColorPickerPocketId(null);
    setReturnToPocketManagerAfterEdit(false);
    setResetError('');
    setShowOnboarding(true);
    setActiveTab('home');
    setReminderOn(false);
    setReminderHour(20);
    setReminderMinute(30);
    setReminderTime('20:30');
    setSavedPinHash(null);
    setBiometricEnabled(false);
    setAutoLockSec(60);
    setIsLocked(false);
    setPinInput('');
    setCurrentPinInput('');
    setNewPinInput('');
    setPinChangeVerified(false);
    setSearchQuery('');
    setPeriodFilter('ALL');
    setRangeStart('');
    setRangeEnd('');
    setPocketFilter('ALL');
    notify('Seluruh data lokal direset.');
  };

  const getPocketColor = (pocket: Pocket, index: number) =>
    pocket.color ?? POCKET_CARD_COLORS[index % POCKET_CARD_COLORS.length];

  const getPocketName = (id?: string) => pockets.find((p) => p.id === id)?.name ?? '';
  const getTransactionCategoryLabel = (transaction: Transaction) =>
    transaction.type === 'TRANSFER' ? 'Pindah antar akun' : transaction.category;

  return (
    <SafeAreaView style={styles.container} edges={['top', 'left', 'right']}>
      <View
        style={styles.appFrame}
        onPointerUp={finishPocketDrag}
        onPointerCancel={finishPocketDrag}
        onTouchEnd={finishPocketDrag}
        onTouchCancel={finishPocketDrag}
      >
      <StatusBar style="light" />
      {/* Header Bersih + Lonceng Notifikasi */}
      <View style={styles.header}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flexShrink: 1 }}>
          <Image
            source={require('./assets/logo-danaloka.jpg')}
            style={{
              width: 36,
              height: 36,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: 'rgba(255,255,255,0.5)',
            }}
            resizeMode="cover"
          />
          <View style={{ flexShrink: 1 }}>
            <Text style={styles.title}>DanaLoka</Text>
            <Text
              style={{ color: '#CBD5E1', fontSize: 13, marginTop: 2, flexShrink: 1 }}
              numberOfLines={1}
            >
              Multi-Dana · Lokal Data
            </Text>
          </View>
        </View>
        <View style={styles.headerActions}>
          <TouchableOpacity
            style={[styles.bellBtn, { position: "relative" }]}
            onPress={() => {
              setOwnerNameDraft(ownerName);
              setShowSettingsModal(true);
            }}
            accessibilityRole="button"
            accessibilityLabel="Buka pengaturan"
          >
            <Ionicons name="settings-outline" size={21} color="#FFFFFF" />
            {availableUpdateVersion ? (
              <View
                pointerEvents="none"
                style={{
                  position: "absolute",
                  top: 5,
                  right: 5,
                  width: 8,
                  height: 8,
                  borderRadius: 4,
                  backgroundColor: "#F59E0B",
                  borderWidth: 1.5,
                  borderColor: "#0F3D3E",
                }}
              />
            ) : null}
          </TouchableOpacity>

        </View>
      </View>

      {statusMsg ? (
        <View style={[
          styles.toast,
          statusTone === 'error' && styles.toastError,
          statusTone === 'warning' && styles.toastWarning,
        ]}>
          <Text style={styles.toastText}>{statusMsg}</Text>
        </View>
      ) : null}

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          style={[styles.body, activeTab === 'analytics' && styles.analyticsBody]}
          contentContainerStyle={{ paddingBottom: 24 }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
        >
        {activeTab === 'home' && (
          <>
            {ownerName ? <Text style={styles.ownerGreeting}>Selamat datang, {ownerName}!</Text> : null}
            {/* Hero Balance Card dengan Gradasi Halus */}
            <LinearGradient
              colors={['#0F3D3E', '#1A5F5A', '#24786D']}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={styles.heroCard}
            >
              <View style={styles.rowBetween}>
                <Text style={styles.heroLabel}>Total Saldo Gabungan</Text>
                <TouchableOpacity onPress={() => setHideBalance((h) => !h)}>
                  <Text style={styles.heroToggle}>{hideBalance ? 'Tampilkan' : 'Sembunyikan'}</Text>
                </TouchableOpacity>
              </View>
              <Text style={styles.heroBalance}>
                {hideBalance ? 'Rp ••••••••' : formatRp(netWorth)}
              </Text>
              <Text style={styles.todaySpendLabel}>
                Keluar hari ini · {hideBalance ? 'Rp ••••••' : formatRp(todayExpense)}
              </Text>
              <View style={styles.runwayPill}>
                <Text style={styles.runwayPillText}>
                  {forecast.runwayDaysMedian !== null
                    ? 'Tahan: ±' + forecast.runwayDaysMedian + ' hari'
                    : netWorth > 0 && forecast.avgDailyExpense > 0 && forecast.medianBurnRate === 0
                    ? 'Tahan: lebih dari 30 hari'
                    : 'Catat pengeluaran atau atur budget untuk estimasi'}
                </Text>
              </View>
            </LinearGradient>

            {showUpdateBanner && (
              <View style={styles.updateBanner}>
                <Text style={styles.updateBannerText}>
                  Pembaruan DanaLoka: pengaturan, anggaran, dan target tujuan kini lebih mudah diakses.
                </Text>
                <TouchableOpacity
                  onPress={() => {
                    setShowUpdateBanner(false);
                    void AsyncStorage.setItem(STORAGE_UPDATE_BANNER_DISMISSED, 'true').catch(() =>
                      notify('Banner ditutup, tetapi preferensi belum dapat disimpan.', 'error')
                    );
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="Tutup pemberitahuan pembaruan"
                  hitSlop={8}
                >
                  <Text style={styles.updateBannerClose}>×</Text>
                </TouchableOpacity>
              </View>
            )}

            {/* 4 Quick Action Tiles */}
            <View style={styles.actionGrid}>
              <TouchableOpacity style={styles.actionTile} onPress={() => openQuickTx('EXPENSE')}>
                <View style={[styles.actionCircle, { backgroundColor: '#FEE2E2' }]}>
                  <Ionicons name="arrow-up-circle" size={26} color="#B91C1C" />
                </View>
                <Text style={styles.actionLabel}>Keluar</Text>
              </TouchableOpacity>

              <TouchableOpacity style={styles.actionTile} onPress={() => openQuickTx('INCOME')}>
                <View style={[styles.actionCircle, { backgroundColor: '#DCFCE7' }]}>
                  <Ionicons name="arrow-down-circle" size={26} color="#15803D" />
                </View>
                <Text style={styles.actionLabel}>Masuk</Text>
              </TouchableOpacity>

              <TouchableOpacity style={styles.actionTile} onPress={() => openQuickTx('TRANSFER')}>
                <View style={[styles.actionCircle, { backgroundColor: '#E6F0EE' }]}>
                  <Ionicons name="swap-horizontal" size={26} color="#0F3D3E" />
                </View>
                <Text style={styles.actionLabel}>Pindah</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.actionTile, (todayExpense > 0 || hasZeroSpendMarkerToday) && styles.actionTileDisabled]}
                onPress={handleZeroSpendToday}
                disabled={todayExpense > 0 || hasZeroSpendMarkerToday}
                accessibilityRole="button"
                accessibilityLabel={
                  todayExpense > 0
                    ? 'Tidak dapat menandai tanpa pengeluaran karena pengeluaran sudah tercatat hari ini'
                    : hasZeroSpendMarkerToday
                    ? 'Tidak ada pengeluaran hari ini sudah ditandai'
                    : 'Tandai tidak ada pengeluaran hari ini'
                }
              >
                <View style={[styles.actionCircle, { backgroundColor: '#FEF3C7' }]}>
                  <Ionicons name="checkmark-done-circle" size={26} color="#B45309" />
                </View>
                <Text style={styles.actionLabel} numberOfLines={2}>
                  {todayExpense > 0
                    ? 'Pengeluaran sudah\ntercatat'
                    : hasZeroSpendMarkerToday
                    ? 'Sudah ditandai\nhari ini'
                    : 'Tanpa pengeluaran\nhari ini'}
                </Text>
              </TouchableOpacity>
            </View>

            {/* Horizontal Carousel Akun & Dompet */}
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Sumber Dana ({pockets.length})</Text>
              <TouchableOpacity onPress={() => setShowAddPocketModal(true)}>
                <Text style={styles.sectionLink}>+ Tambah</Text>
              </TouchableOpacity>
            </View>

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ paddingRight: 16 }}
              style={{ marginBottom: 18 }}
              scrollEnabled={!draggingPocketId}
              {...pocketDragPanResponder.panHandlers}
              onPointerMove={(event) => {
                const pocketId = dragPocketIdRef.current;
                if (!pocketId) return;
                const offset = Math.round((event.nativeEvent.pageX - dragStartXRef.current) / 204);
                movePocketToIndex(pocketId, dragStartIndexRef.current + offset);
              }}
            >
              {pockets.map((p, index) => (
                <View
                  key={p.id}
                  style={[
                    styles.pocketCard,
                    { backgroundColor: getPocketColor(p, index) },
                    draggingPocketId === p.id && styles.pocketCardDragging,
                  ]}
                >
                  <View
                    style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}
                    onPointerDown={(event) => {
                      dragStartXRef.current = event.nativeEvent.pageX;
                      dragStartIndexRef.current = pocketsRef.current.findIndex((pocket) => pocket.id === p.id);
                    }}
                  >
                    <Text style={styles.pocketCardType}>{p.type}</Text>
                    <TouchableOpacity
                      style={[styles.pocketDragHandle, draggingPocketId === p.id && styles.pocketDragHandleActive]}
                      delayLongPress={350}
                      onLongPress={() => {
                        dragPocketIdRef.current = p.id;
                        dragStartIndexRef.current = pocketsRef.current.findIndex((pocket) => pocket.id === p.id);
                        setDraggingPocketId(p.id);
                      }}
                      onPress={() => notify('Tahan ikon geser, lalu pindahkan sumber dana ke kiri atau kanan.')}
                      accessibilityRole="button"
                      accessibilityLabel={`Atur urutan ${p.name}`}
                      accessibilityHint="Tahan lalu geser untuk mengurutkan. Gunakan aksi aksesibilitas untuk memindahkan."
                      accessibilityActions={[
                        { name: 'moveUp', label: 'Pindahkan ke urutan sebelumnya' },
                        { name: 'moveDown', label: 'Pindahkan ke urutan berikutnya' },
                      ]}
                      onAccessibilityAction={(event) => {
                        if (event.nativeEvent.actionName === 'moveUp') movePocket(p.id, -1);
                        if (event.nativeEvent.actionName === 'moveDown') movePocket(p.id, 1);
                      }}
                    >
                      <Ionicons name="reorder-three-outline" size={20} color="#FFFFFF" />
                    </TouchableOpacity>
                  </View>
                  <Text style={styles.pocketCardName} numberOfLines={1}>
                    {p.name}
                  </Text>
                  <Text style={styles.pocketCardBalance}>
                    {hideBalance ? 'Rp ••••••' : formatRp(balances[p.id] ?? 0)}
                  </Text>
                  <View style={styles.pocketCardActions}>
                    <TouchableOpacity
                      style={styles.pocketActionButton}
                      onPress={() => {
                        setReconcilePocketId(null);
                        setEditingPocketId(p.id);
                        setRenameText(p.name);
                        setPocketEditorError('');
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`Ubah nama ${p.name}`}
                    >
                      <Ionicons name="create-outline" size={14} color="#FFFFFF" />
                      <Text style={styles.pocketCardActionText}>Ubah</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.pocketActionButton}
                      onPress={() => {
                        setColorPickerPocketId(p.id);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`Ubah warna ${p.name}`}
                    >
                      <Ionicons name="color-palette-outline" size={14} color="#FFFFFF" />
                      <Text style={styles.pocketCardActionText}>Warna</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              ))}
              </ScrollView>

            {/* Mutasi Terakhir */}
            <View style={styles.card}>
              <View style={styles.sectionHeader}>
                <Text style={styles.cardTitle}>Mutasi Terakhir</Text>
                <TouchableOpacity onPress={() => setActiveTab('ledger')}>
                  <Text style={styles.sectionLink}>Lihat Semua →</Text>
                </TouchableOpacity>
              </View>
              {transactions.length === 0 ? (
                <Text style={styles.mutedText}>Belum ada mutasi tercatat.</Text>
              ) : (
                transactions.slice(0, 5).map((tx) => (
                  <View key={tx.id} style={styles.txRow}>
                    <View style={{ flex: 1, paddingRight: 8 }}>
                      <Text style={styles.txNote} numberOfLines={1}>
                        {displayTransactionNote(tx)}
                      </Text>
                      <Text style={styles.txSub}>
                        {tx.date} • {getPocketName(tx.pocketId)}
                      </Text>
                    </View>
                    <Text style={[styles.txAmt, { color: transactionAmountColor(tx) }]}>
                      {displayTransactionAmount(tx)}
                    </Text>
                  </View>
                ))
              )}
            </View>
          </>
        )}

        {activeTab === 'analytics' && (
          <View style={styles.analyticsPage}>
            <Text style={styles.analyticsHeading}>Analitik</Text>
            <View style={styles.analyticsSegments} accessibilityRole="tablist">
              {([
                ['summary', 'Ringkasan'],
                ['planner', 'Rencana'],
                ['goals', 'Target Tujuan'],
              ] as const).map(([key, label]) => (
                <TouchableOpacity
                  key={key}
                  style={[styles.analyticsSegment, analyticsSection === key && styles.analyticsSegmentActive]}
                  onPress={() => setAnalyticsSection(key)}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: analyticsSection === key }}
                >
                  <Text style={[styles.analyticsSegmentText, analyticsSection === key && styles.analyticsSegmentTextActive]}>
                    {label}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            {analyticsSection === 'summary' && (
              <>
                <View style={[styles.card, styles.analyticsCard, forecast.drift.isDrifting && styles.alertCard]}>
                  <Text style={styles.analyticsCardTitle}>Perkiraan Saldo ke Depan</Text>
                  {hasForecastSummary ? (
                    <>
                      <Text style={styles.analyticsBodyText}>
                        Rata-rata pengeluaran: <Text style={styles.analyticsEmphasis}>
                          {formatRp(forecast.avgDailyExpense)} / hari
                        </Text>
                      </Text>
                      {dailySavingSim > 0 && (
                        <Text style={styles.simulationAppliedLabel}>
                          Dengan simulasi hemat {formatRp(dailySavingSim)} per hari
                        </Text>
                      )}
                      <Text style={styles.runwayExplanation}>
                        Batas ketahanan adalah perkiraan hari sampai saldo habis.
                      </Text>
                      <View style={styles.runwayGrid}>
                        <View style={styles.analyticsRunwayBox}>
                          <Text style={styles.analyticsMutedText}>Batas ketahanan · pola saat ini</Text>
                          <Text style={styles.analyticsRunwayNumber}>
                            {forecast.runwayDaysMedian !== null
                              ? forecast.runwayDaysMedian + ' hari'
                              : forecast.medianBurnRate === 0
                              ? '>30 hari'
                              : '-'}
                          </Text>
                        </View>
                        <View style={styles.analyticsRunwayBox}>
                          <Text style={styles.analyticsMutedText}>Batas ketahanan · perkiraan lebih tinggi</Text>
                          <Text style={[styles.analyticsRunwayNumber, { color: '#FBBF24' }]}>
                            {forecast.runwayDaysConservative !== null
                              ? forecast.runwayDaysConservative + ' hari'
                              : forecast.medianBurnRate === 0
                              ? '>30 hari'
                              : '-'}
                          </Text>
                        </View>
                      </View>
                      {forecast.drift.isDrifting && (
                        <View style={styles.analyticsNotice}>
                          <Text style={styles.analyticsBodyText}>{forecast.drift.message}</Text>
                        </View>
                      )}
                    </>
                  ) : (
                    <Text style={styles.forecastEmptyText}>
                      {netWorth <= 0
                        ? 'Tambahkan saldo awal agar estimasi hari bertahan dapat dihitung.'
                        : 'Catat pengeluaran atau atur budget harian untuk melihat proyeksi.'}
                    </Text>
                  )}
                  {transactions.length > 0 && monthChartContext.historicalPoints.length > 0 && (
                    <TouchableOpacity
                      style={styles.forecastDetailsToggle}
                      onPress={() => setShowForecastChartModal(true)}
                      accessibilityRole="button"
                      accessibilityLabel="Buka grafik saldo dari awal hingga akhir bulan"
                    >
                      <Text style={styles.budgetSetupLink}>Lihat grafik saldo bulan ini</Text>
                      <Ionicons name="chevron-forward" size={16} color="#0F766E" />
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity
                    style={styles.forecastSimulationLink}
                    onPress={() => setShowSavingsSimulationModal(true)}
                    accessibilityRole="button"
                    accessibilityLabel={dailySavingSim > 0
                      ? 'Ubah simulasi hemat yang diterapkan pada perkiraan saldo'
                      : 'Coba simulasi hemat untuk melihat dampaknya pada perkiraan saldo'}
                  >
                    <Ionicons name="leaf-outline" size={16} color="#0F766E" />
                    <Text style={styles.budgetSetupLink}>
                      {dailySavingSim > 0 ? 'Ubah simulasi hemat' : 'Coba simulasi hemat'}
                    </Text>
                    <Ionicons name="chevron-forward" size={15} color="#0F766E" />
                  </TouchableOpacity>
                </View>

                <View style={[styles.card, styles.analyticsCard]}>
                  <View style={styles.budgetCardHeader}>
                    <Text style={[styles.analyticsCardTitle, { marginBottom: 0 }]}>Pengeluaran vs Budget</Text>
                    {(numericBudget === 0 || numericMonthlyBudget === 0) && (
                      <TouchableOpacity
                        onPress={() => setAnalyticsSection('planner')}
                        accessibilityRole="button"
                        accessibilityLabel="Atur budget"
                      >
                        <Text style={styles.budgetSetupLink}>Atur budget</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                  {[
                    { label: 'Hari ini', actual: todayExpense, limit: numericBudget },
                    {
                      label: monthlyBillTotal > 0 ? 'Bulan ini + tagihan' : 'Bulan ini',
                      actual: monthlyBudgetUsed,
                      limit: numericMonthlyBudget,
                    },
                  ].map(({ label, actual, limit }) => {
                    const exceeded = limit > 0 && actual > limit;
                    const percent = limit > 0 ? Math.min(100, Math.round((actual / limit) * 100)) : 0;
                    return (
                      <View key={label} style={styles.budgetComparisonRow}>
                        <View style={styles.categoryBreakdownRow}>
                          <Text style={styles.categoryBreakdownName}>{label}</Text>
                          <Text style={styles.categoryBreakdownValue}>
                            {formatRp(actual)}{limit > 0 ? ` / ${formatRp(limit)}` : ''}
                          </Text>
                        </View>
                        {limit > 0 && (
                          <>
                            <View style={styles.analyticsBarTrack}>
                              <View
                                style={[
                                  styles.analyticsBarFill,
                                  exceeded && styles.analyticsBarFillExceeded,
                                  { width: `${percent}%` },
                                ]}
                              />
                            </View>
                            <Text style={exceeded ? styles.budgetExceededText : styles.budgetRemainingText}>
                              {exceeded
                                ? `Lewat ${formatRp(actual - limit)}`
                                : `Sisa ${formatRp(limit - actual)}`}
                            </Text>
                          </>
                        )}
                      </View>
                    );
                  })}
                </View>

                {transactions.some((transaction) =>
                  (transaction.type === 'EXPENSE' || transaction.type === 'INCOME') &&
                  !transaction.isZeroSpendMarker
                ) && (
                  <View style={[styles.card, styles.analyticsCard]}>
                    <Text style={styles.analyticsCardTitle}>
                      Proporsi {categoryAnalysisType === 'INCOME' ? 'Pemasukan' : 'Pengeluaran'} per Kategori
                    </Text>
                    <View style={[styles.categoryTypeTabs, { marginBottom: 12 }]}>
                      {([
                        ['EXPENSE', 'Pengeluaran'],
                        ['INCOME', 'Pemasukan'],
                      ] as const).map(([type, label]) => (
                        <TouchableOpacity
                          key={type}
                          style={[
                            styles.categoryTypeTab,
                            categoryAnalysisType === type && styles.categoryTypeTabActive,
                          ]}
                          onPress={() => setCategoryAnalysisType(type)}
                          accessibilityRole="tab"
                          accessibilityState={{ selected: categoryAnalysisType === type }}
                        >
                          <Text
                            style={[
                              styles.categoryTypeTabText,
                              categoryAnalysisType === type && styles.categoryTypeTabTextActive,
                            ]}
                          >
                            {label}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                    {categoryBreakdown.length === 0 ? (
                      <Text style={styles.analyticsMutedText}>
                        Belum ada {categoryAnalysisType === 'INCOME' ? 'pemasukan' : 'pengeluaran'} tercatat.
                      </Text>
                    ) : (
                      categoryBreakdown.map(([category, total]) => {
                        const percent = totalCategoryAmount > 0 ? Math.round((total / totalCategoryAmount) * 100) : 0;
                        return (
                          <View key={category} style={{ marginBottom: 10 }}>
                            <View style={styles.categoryBreakdownRow}>
                              <Text style={styles.categoryBreakdownName}>{category}</Text>
                              <Text style={styles.categoryBreakdownValue}>{formatRp(total)} ({percent}%)</Text>
                            </View>
                            <View style={styles.analyticsBarTrack}>
                              <View style={[styles.analyticsBarFill, { width: percent + '%' }]} />
                            </View>
                          </View>
                        );
                      })
                    )}
                  </View>
                )}
              </>
            )}

            {analyticsSection === 'planner' && (
              <>
                <View style={[styles.card, styles.analyticsCard]}>
                  <Text style={styles.analyticsCardTitle}>Target Budget Harian</Text>
                  <Text style={styles.analyticsMutedText}>Acuan estimasi sebelum riwayat transaksi asli terkumpul 14 hari.</Text>
                  {!isEditingBudget && numericBudget > 0 ? (
                    <View style={[styles.rowBetween, { marginTop: 10 }]}>
                      <Text style={styles.analyticsGoalAmount}>{formatRp(numericBudget)} <Text style={styles.analyticsMutedText}>/ hari</Text></Text>
                      <TouchableOpacity
                        style={styles.primaryBtn}
                        onPress={() => {
                          setDailyBudgetDraft(dailyBudget);
                          setIsEditingBudget(true);
                        }}
                      >
                        <Text style={styles.primaryBtnText}>Ubah</Text>
                      </TouchableOpacity>
                    </View>
                  ) : isEditingBudget ? (
                    <View style={{ marginTop: 8 }}>
                      <TextInput
                        style={styles.analyticsInput}
                        placeholder="Contoh: 50.000"
                        placeholderTextColor="#94A3B8"
                        keyboardType="numeric"
                        value={formatDigits(dailyBudgetDraft)}
                        onChangeText={(value) => setDailyBudgetDraft(value.replace(/[^0-9]/g, ''))}
                      />
                      <View style={styles.row}>
                        <TouchableOpacity style={[styles.primaryBtn, { flex: 1 }]} onPress={handleSaveDailyBudget}>
                          <Text style={styles.primaryBtnText}>Simpan Budget</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={[styles.secondaryBtn, { flex: 1 }]}
                          onPress={() => {
                            setDailyBudgetDraft(dailyBudget);
                            setIsEditingBudget(false);
                          }}
                        >
                          <Text style={styles.secondaryBtnText}>Batal</Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  ) : (
                    <TouchableOpacity
                      style={[styles.secondaryBtn, { marginTop: 8 }]}
                      onPress={() => {
                        setDailyBudgetDraft(dailyBudget);
                        setIsEditingBudget(true);
                      }}
                    >
                      <Text style={styles.secondaryBtnText}>Atur budget harian</Text>
                    </TouchableOpacity>
                  )}
                  <Text style={[styles.analyticsFieldLabel, { marginTop: 16 }]}>Budget Bulanan</Text>
                  {!isEditingMonthlyBudget && numericMonthlyBudget > 0 ? (
                    <View style={styles.rowBetween}>
                      <Text style={styles.analyticsGoalAmount}>{formatRp(numericMonthlyBudget)} <Text style={styles.analyticsMutedText}>/ bulan</Text></Text>
                      <TouchableOpacity
                        style={styles.primaryBtn}
                        onPress={() => {
                          setMonthlyBudgetDraft(monthlyBudget);
                          setIsEditingMonthlyBudget(true);
                        }}
                      >
                        <Text style={styles.primaryBtnText}>Ubah</Text>
                      </TouchableOpacity>
                    </View>
                  ) : isEditingMonthlyBudget ? (
                    <>
                      <TextInput
                        style={styles.analyticsInput}
                        placeholder="Contoh: 3.000.000"
                        placeholderTextColor="#94A3B8"
                        keyboardType="numeric"
                        value={formatDigits(monthlyBudgetDraft)}
                        onChangeText={(value) => setMonthlyBudgetDraft(value.replace(/[^0-9]/g, ''))}
                        accessibilityLabel="Budget bulanan"
                      />
                      <View style={styles.row}>
                        <TouchableOpacity style={[styles.primaryBtn, { flex: 1 }]} onPress={handleSaveMonthlyBudget}>
                          <Text style={styles.primaryBtnText}>Simpan Budget</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={[styles.secondaryBtn, { flex: 1 }]}
                          onPress={() => {
                            setMonthlyBudgetDraft(monthlyBudget);
                            setIsEditingMonthlyBudget(false);
                          }}
                        >
                          <Text style={styles.secondaryBtnText}>Batal</Text>
                        </TouchableOpacity>
                      </View>
                    </>
                  ) : (
                    <TouchableOpacity
                      style={[styles.secondaryBtn, { marginTop: 8 }]}
                      onPress={() => {
                        setMonthlyBudgetDraft(monthlyBudget);
                        setIsEditingMonthlyBudget(true);
                      }}
                    >
                      <Text style={styles.secondaryBtnText}>Atur budget bulanan</Text>
                    </TouchableOpacity>
                  )}
                  {(numericBudget > 0 || numericMonthlyBudget > 0) && (
                    <Text style={[styles.analyticsMutedText, { marginTop: 8 }]}>Budget tersimpan lokal sebagai acuan perencanaan.</Text>
                  )}
                </View>
                <View style={[styles.card, styles.analyticsCard]}>
                  <TouchableOpacity
                    style={styles.disclosureHeader}
                    onPress={() => {
                      if (isBillsPlannerExpanded) setIsBillFormExpanded(false);
                      setIsBillsPlannerExpanded(!isBillsPlannerExpanded);
                    }}
                    accessibilityRole="button"
                    accessibilityState={{ expanded: isBillsPlannerExpanded }}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={styles.disclosureTitle}>Perencana Tagihan</Text>
                      <Text style={styles.disclosureSummary} numberOfLines={2}>
                        {manualBills.length > 0
                          ? `${manualBills.slice(0, 2).map((bill) => bill.name).join(', ')}${manualBills.length > 2 ? ` +${manualBills.length - 2}` : ''} · ${formatRp(monthlyBillTotal)}/bulan`
                          : 'Belum ada tagihan tersimpan'}
                      </Text>
                    </View>
                    <Ionicons
                      name={isBillsPlannerExpanded ? 'chevron-up' : 'chevron-down'}
                      size={19}
                      color="#475569"
                    />
                  </TouchableOpacity>
                  {dueBillsToday.length > 0 && (
                    <View style={styles.billDueNotice}>
                      <Text style={styles.billDueTitle}>Tagihan jatuh tempo hari ini</Text>
                      {dueBillsToday.map((bill) => (
                        <Text key={bill.id} style={styles.billDueText}>
                          {bill.name} · {formatRp(bill.amount)}
                        </Text>
                      ))}
                    </View>
                  )}
                  {isBillsPlannerExpanded && (
                    <View style={styles.disclosureContent}>
                      <Text style={styles.analyticsMutedText}>
                        Tagihan rencana ditambahkan ke pengeluaran tercatat.
                      </Text>
                      <Text style={styles.analyticsMutedText}>
                        Pengingat bulanan dijadwalkan pukul 09.00 pada tanggal jatuh tempo jika izin notifikasi aktif.
                        {Platform.OS === 'web' ? ' Di browser, pengingat muncul saat aplikasi dibuka.' : ''}
                      </Text>
                      {manualBills.length > 0 && (
                        <>
                          <Text style={[styles.analyticsEmphasis, { marginTop: 12 }]}>
                            Total tagihan: {formatRp(monthlyBillTotal)}
                          </Text>
                          {numericMonthlyBudget > 0 && (
                            <Text style={monthlyBudgetRemaining < 0 ? styles.budgetExceededText : styles.analyticsMutedText}>
                              {monthlyBudgetRemaining < 0
                                ? `Lewat budget setelah pengeluaran dan tagihan: ${formatRp(Math.abs(monthlyBudgetRemaining))}`
                                : `Sisa setelah pengeluaran dan tagihan: ${formatRp(monthlyBudgetRemaining)}`}
                            </Text>
                          )}
                          {manualBills.map((bill) => (
                            <View key={bill.id} style={styles.billRow}>
                              <View style={{ flex: 1 }}>
                                <Text style={styles.analyticsBodyText}>{bill.name}</Text>
                                <Text style={styles.analyticsMutedText}>Tanggal {bill.dueDay} · {formatRp(bill.amount)}</Text>
                              </View>
                              <TouchableOpacity onPress={() => setManualBills((current) => current.filter((item) => item.id !== bill.id))} accessibilityRole="button" accessibilityLabel={`Hapus tagihan ${bill.name}`}>
                                <Ionicons name="close-circle-outline" size={22} color="#FCA5A5" />
                              </TouchableOpacity>
                            </View>
                          ))}
                        </>
                      )}
                      <TouchableOpacity
                        style={[styles.secondaryBtn, { marginTop: 10 }]}
                        onPress={() => setIsBillFormExpanded((expanded) => !expanded)}
                        accessibilityRole="button"
                        accessibilityState={{ expanded: isBillFormExpanded }}
                      >
                        <Text style={styles.secondaryBtnText}>
                          {isBillFormExpanded ? 'Batal tambah tagihan' : '+ Tambah tagihan'}
                        </Text>
                      </TouchableOpacity>
                      {isBillFormExpanded && (
                        <View style={styles.billForm}>
                          <TextInput
                            style={styles.analyticsInput}
                            placeholder="Nama tagihan"
                            placeholderTextColor="#94A3B8"
                            value={billNameInput}
                            onChangeText={setBillNameInput}
                            maxLength={60}
                            accessibilityLabel="Nama tagihan"
                          />
                          <View style={styles.row}>
                            <TextInput
                              style={[styles.analyticsInput, { flex: 1 }]}
                              placeholder="Nominal Rp"
                              placeholderTextColor="#94A3B8"
                              keyboardType="numeric"
                              value={billAmountInput}
                              onChangeText={(value) => setBillAmountInput(formatDigits(value))}
                              accessibilityLabel="Nominal tagihan"
                            />
                            <TextInput
                              style={[styles.analyticsInput, { width: 94 }]}
                              placeholder="Tgl 1–31"
                              placeholderTextColor="#94A3B8"
                              keyboardType="numeric"
                              value={billDueDayInput}
                              onChangeText={setBillDueDayInput}
                              maxLength={2}
                              accessibilityLabel="Tanggal jatuh tempo tagihan"
                            />
                          </View>
                          <TouchableOpacity style={styles.primaryBtn} onPress={addManualBill}>
                            <Text style={styles.primaryBtnText}>Simpan Tagihan</Text>
                          </TouchableOpacity>
                        </View>
                      )}
                    </View>
                  )}
                </View>
              </>
            )}

            {analyticsSection === 'goals' && (
              <>
                {goals.length > 0 && (
                  <View style={[styles.card, styles.analyticsCard]}>
                    <Text style={styles.analyticsCardTitle}>Progres Target ({goals.length})</Text>
                    {goals.map((goal) => {
                      const linkedPocket = pockets.find((pocket) => pocket.id === goal.pocketId);
                      const currentAmount = Math.max(0, balances[goal.pocketId] ?? 0);
                      const remaining = Math.max(0, goal.targetAmount - currentAmount);
                      const percent = Math.min(100, Math.round((currentAmount / goal.targetAmount) * 100));
                      const daysRemaining = daysUntilDateKey(goal.targetDate);
                      const dailyTarget = daysRemaining > 0
                        ? Math.ceil(remaining / daysRemaining)
                        : remaining;
                      const progressStatus = remaining === 0
                        ? 'Target tercapai'
                        : daysRemaining < 0
                        ? `Tenggat lewat ${Math.abs(daysRemaining)} hari`
                        : daysRemaining === 0
                        ? `Hari terakhir · sisihkan ${formatRp(dailyTarget)}`
                        : `${daysRemaining} hari lagi · ${formatRp(dailyTarget)}/hari`;
                      return (
                        <View key={goal.id} style={styles.savedGoalCard}>
                          <View style={styles.budgetCardHeader}>
                            <View style={{ flex: 1 }}>
                              <Text style={styles.analyticsBodyText}>{goal.name}</Text>
                              <Text style={styles.analyticsMutedText}>
                                {linkedPocket?.name ?? 'Sumber Dana tidak ditemukan'}
                              </Text>
                            </View>
                            <TouchableOpacity
                              onPress={() => setPendingGoalDeleteId(goal.id)}
                              accessibilityRole="button"
                              accessibilityLabel={`Hapus target ${goal.name}`}
                              hitSlop={8}
                            >
                              <Ionicons name="trash-outline" size={19} color="#B42318" />
                            </TouchableOpacity>
                          </View>
                          <View style={styles.categoryBreakdownRow}>
                            <Text style={styles.categoryBreakdownName}>Progres</Text>
                            <Text style={styles.categoryBreakdownValue}>
                              {formatRp(currentAmount)} / {formatRp(goal.targetAmount)}
                            </Text>
                          </View>
                          <View style={styles.analyticsBarTrack}>
                            <View style={[styles.analyticsBarFill, { width: `${percent}%` }]} />
                          </View>
                          <Text style={styles.goalProgressStatus}>{percent}% · {progressStatus}</Text>
                          <Text style={styles.analyticsMutedText}>
                            Tenggat {parseDateKey(goal.targetDate).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                )}

                <View style={[styles.card, styles.analyticsCard]}>
                  <TouchableOpacity
                    style={styles.disclosureHeader}
                    onPress={() => {
                      if (isGoalFormExpanded) setShowGoalPocketDropdown(false);
                      setIsGoalFormExpanded((expanded) => !expanded);
                    }}
                    accessibilityRole="button"
                    accessibilityState={{ expanded: isGoalFormExpanded }}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={styles.disclosureTitle}>
                        {goals.length > 0 ? 'Tambah Target' : 'Target Tujuan'}
                      </Text>
                      <Text style={styles.disclosureSummary}>
                        {goals.length > 0
                          ? `${goals.length} target tersimpan · tekan untuk menambah`
                          : 'Buat target dan pantau progresnya di sini'}
                      </Text>
                    </View>
                    <Ionicons
                      name={isGoalFormExpanded ? 'chevron-up' : 'chevron-down'}
                      size={19}
                      color="#475569"
                    />
                  </TouchableOpacity>
                  {isGoalFormExpanded && (
                    <View style={styles.disclosureContent}>
                  <Text style={styles.analyticsFieldLabel}>Nama Target</Text>
                  <TextInput
                    style={styles.analyticsInput}
                    placeholder="Contoh: Beli Rumah"
                    placeholderTextColor="#94A3B8"
                    value={goalNameInput}
                    onChangeText={setGoalNameInput}
                    maxLength={50}
                    accessibilityLabel="Nama Target"
                  />
                  <Text style={styles.analyticsFieldLabel}>Nominal tujuan</Text>
                  <TextInput
                    style={styles.analyticsInput}
                    placeholder="Contoh: 5.000.000"
                    placeholderTextColor="#94A3B8"
                    keyboardType="numeric"
                    value={goalAmountInput ? formatDigits(goalAmountInput) : ''}
                    onChangeText={(value) => setGoalAmountInput(value.replace(/[^0-9]/g, ''))}
                    accessibilityLabel="Nominal tujuan"
                  />
                  <Text style={styles.analyticsFieldLabel}>Tanggal target tercapai</Text>
                  <TouchableOpacity
                    style={[styles.datePickButton, { justifyContent: 'center' }]}
                    onPress={() => openCalendar('goal')}
                    accessibilityRole="button"
                    accessibilityLabel={`Pilih tanggal target, saat ini ${parseDateKey(goalTargetDate).toLocaleDateString('id-ID')}`}
                  >
                    <Text style={styles.datePickValue}>
                      {parseDateKey(goalTargetDate).toLocaleDateString('id-ID', {
                        weekday: 'long',
                        day: 'numeric',
                        month: 'long',
                        year: 'numeric',
                      })}
                    </Text>
                  </TouchableOpacity>
                  <Text style={[styles.analyticsFieldLabel, { marginTop: 8 }]}>
                    Sumber Dana untuk melacak progres
                  </Text>
                  <TouchableOpacity
                    style={styles.goalPocketSelect}
                    onPress={() => setShowGoalPocketDropdown((open) => !open)}
                    accessibilityRole="button"
                    accessibilityState={{ expanded: showGoalPocketDropdown }}
                    accessibilityLabel={
                      selectedGoalPocket
                        ? `Sumber Dana dipilih: ${selectedGoalPocket.name}, saldo ${formatRp(Math.max(0, balances[selectedGoalPocket.id] ?? 0))}`
                        : 'Pilih Sumber Dana'
                    }
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={styles.goalPocketSelectName}>
                        {selectedGoalPocket?.name ?? 'Pilih Sumber Dana'}
                      </Text>
                      {selectedGoalPocket && (
                        <Text style={styles.goalPocketSelectBalance}>
                          Saldo {formatRp(Math.max(0, balances[selectedGoalPocket.id] ?? 0))}
                        </Text>
                      )}
                    </View>
                    <Ionicons name={showGoalPocketDropdown ? 'chevron-up' : 'chevron-down'} size={18} color="#475569" />
                  </TouchableOpacity>
                  {showGoalPocketDropdown && (
                    <View style={styles.goalPocketDropdownList}>
                      {availableGoalPockets.map((pocket) => (
                        <TouchableOpacity
                          key={pocket.id}
                          style={[
                            styles.goalPocketOption,
                            selectedGoalPocketId === pocket.id && styles.goalPocketOptionActive,
                          ]}
                          onPress={() => {
                            setSelectedGoalPocketId(pocket.id);
                            setShowGoalPocketDropdown(false);
                          }}
                          accessibilityRole="button"
                          accessibilityState={{ selected: selectedGoalPocketId === pocket.id }}
                          accessibilityLabel={`${pocket.name}, saldo ${formatRp(Math.max(0, balances[pocket.id] ?? 0))}`}
                        >
                          <Text style={[
                            styles.goalPocketName,
                            selectedGoalPocketId === pocket.id && styles.goalPocketNameActive,
                          ]}>
                            {pocket.name}
                          </Text>
                          <Text style={[
                            styles.goalPocketBalance,
                            selectedGoalPocketId === pocket.id && styles.goalPocketNameActive,
                          ]}>
                            {formatRp(Math.max(0, balances[pocket.id] ?? 0))}
                          </Text>
                        </TouchableOpacity>
                      ))}
                      {availableGoalPockets.length === 0 && (
                        <Text style={styles.analyticsMutedText}>
                          Semua sumber dana aktif sudah dipakai target lain.
                        </Text>
                      )}
                      <TouchableOpacity
                        style={styles.goalPocketAddButton}
                        onPress={() => {
                          setNewPocketType('SAVINGS');
                          setNewPocketName(goalNameInput.trim() ? `Tabungan ${goalNameInput.trim()}` : 'Tabungan Tujuan');
                          setNewPocketBalance('0');
                          setShowGoalPocketDropdown(false);
                          setShowAddPocketModal(true);
                        }}
                      >
                        <Text style={styles.secondaryBtnText}>+ Tambah Sumber Dana Tabungan</Text>
                      </TouchableOpacity>
                    </View>
                  )}
                  <View style={styles.goalResult}>
                    <Text style={styles.analyticsMutedText}>Kebutuhan menabung harian</Text>
                    <Text style={styles.goalResultAmount}>
                      {goalDraftSummary.dailyTarget === null
                        ? '—'
                        : !selectedGoalPocketId
                        ? 'Pilih sumber dana'
                        : goalDraftSummary.remaining === 0
                        ? 'Target tercapai'
                        : `${formatRp(goalDraftSummary.dailyTarget)} / hari`}
                    </Text>
                  </View>
                  <TouchableOpacity style={styles.primaryBtn} onPress={handleAddGoal}>
                    <Text style={styles.primaryBtnText}>Simpan Target</Text>
                  </TouchableOpacity>
                    </View>
                  )}
                </View>
              </>
            )}
          </View>
        )}

        {activeTab === 'ledger' && (
          <>
            <View style={styles.card}>
              <Text style={styles.cardTitle}>
                Mutasi & Ekspor ({filteredTransactions.length})
              </Text>

              {/* Filter Per Sumber Dana */}
              <View style={{ flexDirection: 'row', gap: 8, marginBottom: 10 }}>
                <TouchableOpacity
                  style={{
                    flex: 1,
                    flexDirection: 'row',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    borderWidth: 1,
                    borderColor: '#CBD5E1',
                    borderRadius: 10,
                    paddingHorizontal: 12,
                    paddingVertical: 9,
                    backgroundColor: '#F8FAFC',
                  }}
                  onPress={() => setShowAccountFilterModal(true)}
                >
                  <Text style={{ fontSize: 14, color: '#0F172A', fontWeight: '600' }} numberOfLines={1}>
                    {pocketFilter === 'ALL'
                      ? 'Semua Akun'
                      : pockets.find((p) => p.id === pocketFilter)?.name || 'Akun'}
                  </Text>
                  <Ionicons name="chevron-down" size={14} color="#64748B" />
                </TouchableOpacity>

                <TouchableOpacity
                  style={{
                    flex: 1,
                    flexDirection: 'row',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    borderWidth: 1,
                    borderColor: '#CBD5E1',
                    borderRadius: 10,
                    paddingHorizontal: 12,
                    paddingVertical: 9,
                    backgroundColor: '#F8FAFC',
                  }}
                  onPress={() => setShowPeriodFilterModal(true)}
                >
                  <Text style={{ fontSize: 14, color: '#0F172A', fontWeight: '600' }} numberOfLines={1}>
                    {periodFilter === 'ALL'
                      ? 'Semua Periode'
                      : periodFilter === 'WEEK'
                        ? 'Minggu Ini'
                        : periodFilter === 'MONTH'
                          ? 'Bulan Ini'
                          : periodFilter === 'YEAR'
                            ? 'Tahun Ini'
                            : 'Pilih Rentang'}
                  </Text>
                  <Ionicons name="chevron-down" size={14} color="#64748B" />
                </TouchableOpacity>
              </View>

              {periodFilter === 'CUSTOM' && (
                <View style={{ flexDirection: 'row', gap: 8, marginBottom: 8 }}>
                  <TouchableOpacity style={[styles.datePickButton, { flex: 1 }]} onPress={() => openCalendar('start')}>
                    <Text style={styles.datePickLabel}>Dari</Text>
                    <Text style={styles.datePickValue}>{rangeStart || 'Pilih tanggal'}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={[styles.datePickButton, { flex: 1 }]} onPress={() => openCalendar('end')}>
                    <Text style={styles.datePickLabel}>Sampai</Text>
                    <Text style={styles.datePickValue}>{rangeEnd || 'Pilih tanggal'}</Text>
                  </TouchableOpacity>
                </View>
              )}

              <TextInput
                style={styles.input}
                placeholder="Cari catatan, kategori, atau tanggal..."
                placeholderTextColor="#64748B"
                value={searchQuery}
                onChangeText={setSearchQuery}
              />

              <View style={[styles.row, { flexWrap: 'wrap', marginBottom: 10 }]}>
                <TouchableOpacity
                  style={[styles.secondaryBtn, { marginRight: 6, marginBottom: 6 }]}
                  onPress={async () => notify(await exportToExcel(pockets, filteredTransactions, periodFilter))}
                >
                  <Text style={styles.secondaryBtnText}>Ekspor .XLSX</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.secondaryBtn, { marginRight: 6, marginBottom: 6 }]}
                  onPress={async () => notify(await exportBackupJson(pockets, transactions))}
                >
                  <Text style={styles.secondaryBtnText}>Backup .JSON</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[styles.secondaryBtn, { marginBottom: 6 }]} onPress={handleRestore}>
                  <Text style={styles.secondaryBtnText}>Restore .JSON</Text>
                </TouchableOpacity>
              </View>

              {filteredTransactions.length === 0 ? (
                <Text style={styles.mutedText}>Tidak ada mutasi yang sesuai filter.</Text>
              ) : (
                filteredTransactions.slice(0, 60).map((tx) => (
                  <View key={tx.id} style={styles.txRow}>
                    <View style={{ flex: 1, paddingRight: 8 }}>
                      <Text style={styles.txNote}>{displayTransactionNote(tx)}</Text>
                      <Text style={styles.txSub}>
                        {tx.date} • {getPocketName(tx.pocketId)}
                        {tx.type === 'TRANSFER' && tx.toPocketId ? ' → ' + getPocketName(tx.toPocketId) : ''} •{' '}
                        {getTransactionCategoryLabel(tx)}
                      </Text>
                    </View>
                    <View style={{ alignItems: 'flex-end' }}>
                      <Text style={[styles.txAmt, { color: transactionAmountColor(tx) }]}>
                        {displayTransactionAmount(tx)}
                      </Text>
                      <View style={{ flexDirection: 'row', gap: 10, marginTop: 2 }}>
                        {!tx.isZeroSpendMarker && (
                          <TouchableOpacity onPress={() => openEditTx(tx)}>
                            <Text style={[styles.deleteText, { color: '#0F3D3E' }]}>Edit</Text>
                          </TouchableOpacity>
                        )}
                        <TouchableOpacity onPress={() => handleDeleteTransaction(tx.id)}>
                          <Text style={styles.deleteText}>Hapus</Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  </View>
                ))
              )}
            </View>

            <View style={[styles.card, { marginTop: 12 }]}>
              <View style={styles.sectionHeader}>
                <Text style={styles.cardTitle}>Keamanan Aplikasi</Text>
                <Text style={styles.mutedText}>
                  {savedPinHash ? (biometricEnabled ? 'PIN + Biometrik Aktif' : 'PIN Aktif') : 'Nonaktif'}
                </Text>
              </View>
              <TouchableOpacity
                style={[styles.secondaryBtn, { marginTop: 10 }]}
                onPress={openPinSettings}
              >
                <Text style={styles.secondaryBtnText}>
                  {savedPinHash ? 'Ubah / Hapus PIN' : 'Atur PIN Aplikasi'}
                </Text>
              </TouchableOpacity>
            </View>

            {/* Footer Info Privasi di Bawah Tab Mutasi */}
            <TouchableOpacity style={styles.privacyFooterBtn} onPress={() => setShowPrivacyModal(true)}>
              <Text style={styles.privacyFooterText}>Tentang Privasi Data Lokal</Text>
            </TouchableOpacity>
          </>
        )}
      </ScrollView>
      </KeyboardAvoidingView>

      {showIntroSplash && (
        <View
          pointerEvents="auto"
          style={{
            position: 'absolute',
            top: 0,
            right: 0,
            bottom: 0,
            left: 0,
            zIndex: 999,
            backgroundColor: '#0F3D3E',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Animated.View
            style={{
              opacity: introOpacity,
              transform: [{ translateY: introTranslateY }, { scale: introScale }],
              alignItems: 'center',
            }}
          >
            <Image
              source={require('./assets/logo-danaloka.jpg')}
              style={{ width: 96, height: 96, borderRadius: 22, marginBottom: 14 }}
              resizeMode="cover"
            />
            <Text style={{ color: '#FFFFFF', fontSize: 26, fontWeight: '700', letterSpacing: 0.6 }}>
              DanaLoka
            </Text>
            <Text style={{ color: '#D5E5E1', fontSize: 14, fontWeight: '500', letterSpacing: 0.15, marginTop: 6 }}>
              Multi-Dana · Lokal Data
            </Text>
            <Text style={{ color: '#D5E5E1', fontSize: 14, fontWeight: '500', letterSpacing: 0.15, marginTop: 6 }}>
              Kendali penuh arus kas Anda
            </Text>
          </Animated.View>
        </View>
      )}

      <Modal
        visible={showSavingsSimulationModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowSavingsSimulationModal(false)}
      >
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxHeight: '86%', paddingBottom: 14 }]}>
            <ScrollView
              style={{ flexShrink: 1 }}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              <Text style={styles.modalTitle}>Coba Simulasi Hemat</Text>
              <Text style={styles.mutedText}>
                Pilih perkiraan hemat per hari untuk melihat dampaknya pada estimasi “Tahan” di Analitik. Saldo dan catatan transaksi tidak berubah.
              </Text>
              <Text style={[styles.analyticsFieldLabel, { marginTop: 12 }]}>Hemat per hari</Text>
              <View style={[styles.row, { flexWrap: 'wrap' }]}>
                {[0, 5000, 10000, 25000, 50000].map((value) => (
                  <TouchableOpacity
                    key={value}
                    style={[styles.analyticsChip, dailySavingSim === value && styles.analyticsChipActive]}
                    onPress={() => {
                      setDailySavingSim(value);
                      setCustomSaveInput(value === 0 ? '' : formatDigits(String(value)));
                    }}
                    accessibilityRole="button"
                    accessibilityState={{ selected: dailySavingSim === value }}
                    accessibilityLabel={`Simulasi hemat ${formatRp(value)} per hari`}
                  >
                    <Text style={[styles.analyticsChipText, dailySavingSim === value && styles.chipTextActive]}>
                      {value === 0 ? 'Rp 0' : `${value / 1000} rb`}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
              <TextInput
                style={styles.input}
                placeholder="Atau masukkan jumlah sendiri"
                placeholderTextColor="#64748B"
                keyboardType="numeric"
                value={customSaveInput}
                onChangeText={(value) => setCustomSaveInput(formatDigits(value))}
                accessibilityLabel="Jumlah hemat per hari"
              />
              {manualSavingDraftAmount !== dailySavingSim && (
                <TouchableOpacity
                  style={styles.primaryBtn}
                  onPress={() => {
                    setDailySavingSim(manualSavingDraftAmount);
                    setCustomSaveInput(manualSavingDraftAmount > 0 ? formatDigits(String(manualSavingDraftAmount)) : '');
                    notify(`Simulasi diterapkan: ${formatRp(manualSavingDraftAmount)} per hari.`);
                  }}
                >
                  <Text style={styles.primaryBtnText}>Terapkan simulasi</Text>
                </TouchableOpacity>
              )}
              <View style={styles.goalResult}>
                <Text style={styles.analyticsMutedText}>Perkiraan “Tahan” dengan simulasi saat ini</Text>
                <Text style={styles.goalResultAmount}>
                  {forecast.runwayDaysMedian !== null
                    ? `±${forecast.runwayDaysMedian} hari`
                    : netWorth > 0 && forecast.avgDailyExpense > 0 && forecast.medianBurnRate === 0
                    ? 'Lebih dari 30 hari'
                    : 'Belum tersedia'}
                </Text>
                {!hasForecastSummary && (
                  <Text style={styles.analyticsMutedText}>
                    Catat pengeluaran atau atur budget harian agar perkiraan dapat dihitung.
                  </Text>
                )}
              </View>
            </ScrollView>
            <TouchableOpacity
              style={[styles.secondaryBtn, { marginTop: 10 }]}
              onPress={() => setShowSavingsSimulationModal(false)}
            >
              <Text style={styles.secondaryBtnText}>Tutup</Text>
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <Modal
        visible={showForecastChartModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowForecastChartModal(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxHeight: '90%' }]}>
            <View style={styles.forecastModalHeader}>
              <Text style={styles.modalTitle}>Saldo bulan ini</Text>
              <TouchableOpacity
                onPress={() => setShowForecastChartModal(false)}
                accessibilityRole="button"
                accessibilityLabel="Tutup grafik saldo"
                hitSlop={8}
              >
                <Text style={styles.updateGuideClose}>×</Text>
              </TouchableOpacity>
            </View>
            <Text style={styles.mutedText}>
              Saldo tercatat dari awal bulan disambung dengan perkiraan sampai akhir bulan.
            </Text>
            <ScrollView style={{ flexShrink: 1 }} showsVerticalScrollIndicator={false}>
              <ForecastChart
                historicalPoints={monthChartContext.historicalPoints}
                forecastPoints={monthEndForecastPoints}
                daysInMonth={monthChartContext.daysInMonth}
                monthLabel={monthChartContext.monthLabel}
              />
            </ScrollView>
            <TouchableOpacity
              style={[styles.secondaryBtn, { marginTop: 10 }]}
              onPress={() => setShowForecastChartModal(false)}
            >
              <Text style={styles.secondaryBtnText}>Tutup</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <Modal visible={showSettingsModal} transparent animationType="fade" onRequestClose={() => setShowSettingsModal(false)}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { paddingBottom: 14, maxHeight: '88%' }]}>
            <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
              <Text style={styles.modalTitle}>Pengaturan DanaLoka</Text>
              <Text style={styles.settingsSectionTitle}>Profil Pemilik</Text>
              <TextInput
                style={styles.input}
                value={ownerNameDraft}
                onChangeText={setOwnerNameDraft}
                placeholder="Nama pemilik"
                placeholderTextColor="#64748B"
                maxLength={60}
                accessibilityLabel="Nama pemilik"
              />
              <TouchableOpacity
                style={[styles.primaryBtn, { marginBottom: 14 }]}
                onPress={() => void (async () => {
                  const name = ownerNameDraft.trim();
                  try {
                    await AsyncStorage.setItem(STORAGE_OWNER_NAME, name);
                    setOwnerName(name);
                    setShowSettingsModal(false);
                    notify(name ? `Profil ${name} tersimpan.` : 'Nama pemilik dihapus.');
                  } catch {
                    notify('Nama pemilik tidak dapat disimpan. Coba lagi.', 'error');
                  }
                })()}
              >
                <Text style={styles.primaryBtnText}>{ownerName ? 'Ubah Nama' : 'Simpan Nama'}</Text>
              </TouchableOpacity>
              <Text style={styles.settingsSectionTitle}>Pengaturan Aplikasi</Text>
              <TouchableOpacity
                style={styles.settingsRow}
                onPress={() => {
                  setShowSettingsModal(false);
                  openPinSettings();
                }}
              >
                <Ionicons name="shield-checkmark-outline" size={19} color="#0F3D3E" />
                <View style={{ flex: 1 }}>
                  <Text style={styles.settingsRowTitle}>Keamanan PIN & Biometrik</Text>
                  <Text style={styles.settingsRowSub}>{savedPinHash ? 'Kelola PIN dan kunci biometrik' : 'Atur kunci aplikasi'}</Text>
                </View>
                <Ionicons name="chevron-forward" size={17} color="#64748B" />
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.settingsRow}
                onPress={() => {
                  setShowSettingsModal(false);
                  setShowNotifModal(true);
                }}
              >
                <Ionicons name="notifications-outline" size={19} color="#0F3D3E" />
                <View style={{ flex: 1 }}>
                  <Text style={styles.settingsRowTitle}>Pengingat Harian</Text>
                  <Text style={styles.settingsRowSub}>{reminderOn ? `Setiap hari pukul ${reminderTime}` : 'Belum diaktifkan'}</Text>
                </View>
                <Ionicons name="chevron-forward" size={17} color="#64748B" />
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.settingsRow}
                onPress={() => {
                  setShowSettingsModal(false);
                  setShowPocketManagerModal(true);
                }}
              >
                <Ionicons name="wallet-outline" size={19} color="#0F3D3E" />
                <View style={{ flex: 1 }}>
                  <Text style={styles.settingsRowTitle}>Kelola Sumber Dana</Text>
                  <Text style={styles.settingsRowSub}>Lihat saldo dan hapus sumber dana yang kosong</Text>
                </View>
                <Ionicons name="chevron-forward" size={17} color="#64748B" />
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.settingsRow}
                onPress={() => {
                  setShowSettingsModal(false);
                  setReturnToTxAfterCategoryManager(false);
                  setEditingCategory(null);
                  setShowCategoryModal(true);
                }}
              >
                <Ionicons name="list-outline" size={19} color="#0F3D3E" />
                <View style={{ flex: 1 }}>
                  <Text style={styles.settingsRowTitle}>Kelola Kategori</Text>
                  <Text style={styles.settingsRowSub}>Tambah, ubah, atau hapus kategori</Text>
                </View>
                <Ionicons name="chevron-forward" size={17} color="#64748B" />
              </TouchableOpacity>
              <Text style={[styles.settingsSectionTitle, styles.updateSectionTitle]}>Pembaruan Aplikasi</Text>
              <View style={styles.updateVersionRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.settingsRowTitle}>Versi terpasang</Text>
                  <Text style={styles.settingsRowSub}>{INSTALLED_VERSION_LABEL}</Text>
                </View>
                <TouchableOpacity
                  style={[styles.primaryBtn, styles.updateCheckButton]}
                  onPress={() => void checkForUpdates()}
                  disabled={isCheckingUpdate}
                  accessibilityRole="button"
                  accessibilityLabel="Cek Pembaruan"
                  accessibilityState={{ disabled: isCheckingUpdate }}
                >
                  <Text style={styles.primaryBtnText}>
                    {isCheckingUpdate ? 'Memeriksa…' : 'Cek Pembaruan'}
                  </Text>
                </TouchableOpacity>
              </View>
              <TouchableOpacity
                style={styles.settingsRow}
                onPress={() => {
                  setUpdateCheckStatus('');
                  setAvailableUpdateVersion(null);
                  setShowSettingsModal(false);
                  setShowUpdateGuide(true);
                }}
                accessibilityRole="button"
                accessibilityLabel="Buka panduan pembaruan aplikasi"
              >
                <Ionicons name="help-circle-outline" size={19} color="#0F3D3E" />
                <View style={{ flex: 1 }}>
                  <Text style={styles.settingsRowTitle}>Panduan pemasangan APK</Text>
                  <Text style={styles.settingsRowSub}>Cara memasang pembaruan dengan aman</Text>
                </View>
                <Ionicons name="chevron-forward" size={17} color="#64748B" />
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.settingsRow}
                onPress={async () => {
                  setShowSettingsModal(false);
                  notify(await exportBackupJson(pockets, transactions));
                }}
              >
                <Ionicons name="download-outline" size={19} color="#0F3D3E" />
                <View style={{ flex: 1 }}>
                  <Text style={styles.settingsRowTitle}>Backup lokal</Text>
                  <Text style={styles.settingsRowSub}>Ekspor data sebagai file JSON</Text>
                </View>
                <Ionicons name="chevron-forward" size={17} color="#64748B" />
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.settingsRow}
                onPress={() => {
                  setShowSettingsModal(false);
                  setShowPrivacyModal(true);
                }}
              >
                <Ionicons name="information-circle-outline" size={19} color="#0F3D3E" />
                <View style={{ flex: 1 }}>
                  <Text style={styles.settingsRowTitle}>Privasi Data</Text>
                  <Text style={styles.settingsRowSub}>Cara DanaLoka menyimpan dan menggunakan data</Text>
                </View>
                <Ionicons name="chevron-forward" size={17} color="#64748B" />
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.settingsRow, { borderBottomWidth: 0 }]}
                onPress={() => {
                  setShowSettingsModal(false);
                  setResetError('');
                  setShowResetConfirmModal(true);
                }}
              >
                <Ionicons name="trash-outline" size={19} color="#B91C1C" />
                <View style={{ flex: 1 }}>
                  <Text style={[styles.settingsRowTitle, { color: '#B91C1C' }]}>Reset Data</Text>
                  <Text style={styles.settingsRowSub}>Hapus data lokal dari perangkat</Text>
                </View>
                <Ionicons name="chevron-forward" size={17} color="#64748B" />
              </TouchableOpacity>
            </ScrollView>
            <TouchableOpacity style={[styles.secondaryBtn, { marginTop: 10 }]} onPress={() => setShowSettingsModal(false)}>
              <Text style={styles.secondaryBtnText}>Tutup</Text>
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <Modal
        visible={showUpdateGuide}
        transparent
        animationType="fade"
        onRequestClose={() => {
          setShowUpdateGuide(false);
          setShowSettingsModal(true);
        }}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxHeight: '88%' }]}>
            <ScrollView style={{ flexShrink: 1 }} showsVerticalScrollIndicator={false}>
              <View style={styles.updateGuideHeader}>
                <Text style={styles.updateGuideTitle}>
                  {availableUpdateVersion
                    ? `Versi ${availableUpdateVersion} tersedia`
                    : updateCheckStatus
                    ? 'Hasil cek pembaruan'
                    : 'Panduan pemasangan APK'}
                </Text>
                <TouchableOpacity
                  onPress={() => {
                    setShowUpdateGuide(false);
                    setShowSettingsModal(true);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="Tutup panduan pembaruan"
                  hitSlop={8}
                >
                  <Text style={styles.updateGuideClose}>×</Text>
                </TouchableOpacity>
              </View>

              {updateCheckStatus ? (
                <Text style={styles.updateCheckStatus}>{updateCheckStatus}</Text>
              ) : null}

              {availableUpdateVersion || !updateCheckStatus ? (
                <>
                  <Text style={styles.updateGuideText}>
                    1. Unduh APK terbaru dari sumber resmi DanaLoka.
                  </Text>
                  <Text style={styles.updateGuideText}>
                    2. Pasang di atas aplikasi yang sudah ada agar data dan PIN tetap tersimpan.
                  </Text>
                  <Text style={styles.updateGuideText}>
                    3. Jika Android menolak karena APK tidak cocok dengan aplikasi lama, buat backup lokal sebelum menghapus aplikasi lama. Setelah memasang APK baru, pulihkan backup.
                  </Text>
                </>
              ) : null}
            </ScrollView>

            {availableUpdateVersion && updateDownloadUrl ? (
              <TouchableOpacity
                style={[styles.primaryBtn, { marginTop: 12 }]}
                onPress={() => {
                  const safeUrl = /^https:\/\//i.test(updateDownloadUrl.trim())
                    ? updateDownloadUrl.trim()
                    : 'https://github.com/mochafifulislam/danaloka-app/releases';
                  Linking.openURL(safeUrl).catch(() => {
                    setUpdateCheckStatus(
                      'Gagal membuka tautan unduhan. Buka GitHub Releases DanaLoka secara manual.'
                    );
                  });
                }}
              >
                <Text style={styles.primaryBtnText}>
                  Unduh APK {availableUpdateVersion.startsWith('v') ? availableUpdateVersion : `v${availableUpdateVersion}`}
                </Text>
              </TouchableOpacity>
            ) : null}

            {updateCheckStatus && !availableUpdateVersion ? (
              <TouchableOpacity
                style={[styles.secondaryBtn, { marginTop: 10 }]}
                onPress={() => setUpdateCheckStatus('')}
              >
                <Text style={styles.secondaryBtnText}>Lihat panduan pemasangan APK</Text>
              </TouchableOpacity>
            ) : null}

            <TouchableOpacity
              style={[styles.secondaryBtn, { marginTop: 12 }]}
              onPress={() => {
                setShowUpdateGuide(false);
                setShowSettingsModal(true);
              }}
            >
              <Text style={styles.secondaryBtnText}>Kembali ke Pengaturan</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <Modal
        visible={editingPocketId !== null || reconcilePocketId !== null}
        transparent
        animationType="slide"
        onRequestClose={closePocketEditor}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.modalBackdrop}
        >
          <View style={[styles.modalCard, { maxHeight: '88%' }]}>
            <ScrollView
              style={{ flexShrink: 1 }}
              keyboardShouldPersistTaps="handled"
              automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
              showsVerticalScrollIndicator={false}
            >
              <Text style={styles.modalTitle}>
                {editingPocketId ? 'Ubah nama sumber dana' : 'Sesuaikan saldo'}
              </Text>
              <Text style={styles.mutedText}>
                {pockets.find((pocket) => pocket.id === (editingPocketId ?? reconcilePocketId))?.name ?? ''}
              </Text>
              <Text style={styles.miniLabel}>
                {editingPocketId ? 'Nama sumber dana' : 'Saldo aktual (Rp)'}
              </Text>
              <TextInput
                style={styles.input}
                value={editingPocketId ? renameText : reconcileActualText}
                onChangeText={(value) => {
                  setPocketEditorError('');
                  if (editingPocketId) setRenameText(value);
                  else setReconcileActualText(formatDigits(value));
                }}
                placeholder={editingPocketId ? 'Contoh: Tabungan' : 'Masukkan saldo sebenarnya'}
                placeholderTextColor="#64748B"
                keyboardType={editingPocketId ? 'default' : 'numeric'}
                autoFocus
                accessibilityLabel={editingPocketId ? 'Nama sumber dana' : 'Saldo aktual'}
              />
              {pocketEditorError ? (
                <Text style={{ color: '#B42318', fontSize: 14, marginTop: 6 }}>
                  {pocketEditorError}
                </Text>
              ) : null}
            </ScrollView>
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
              <TouchableOpacity
                style={[styles.secondaryBtn, { flex: 1 }]}
                onPress={closePocketEditor}
              >
                <Text style={styles.secondaryBtnText}>Batal</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.primaryBtn, { flex: 1 }]}
                onPress={() => {
                  if (editingPocketId) handleSaveRename(editingPocketId);
                  else if (reconcilePocketId) handleSaveReconcile(reconcilePocketId);
                }}
              >
                <Text style={styles.primaryBtnText}>Simpan</Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <Modal
        visible={colorPickerPocketId !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setColorPickerPocketId(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Warna Sumber Dana</Text>
            <Text style={styles.mutedText}>
              {pockets.find((pocket) => pocket.id === colorPickerPocketId)?.name}
            </Text>
            <Text style={styles.analyticsFieldLabel}>Pilih warna</Text>
            <View style={styles.pocketColorOptions}>
              {POCKET_CARD_COLORS.map((color) => (
                <TouchableOpacity
                  key={color}
                  style={[
                    styles.pocketColorSwatch,
                    { backgroundColor: color },
                    pockets.find((pocket) => pocket.id === colorPickerPocketId)?.color === color &&
                      styles.pocketColorSwatchSelected,
                  ]}
                  onPress={() => {
                    if (colorPickerPocketId) handleSelectPocketColor(colorPickerPocketId, color);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={`Pilih warna ${color}`}
                  accessibilityState={{
                    selected: pockets.find((pocket) => pocket.id === colorPickerPocketId)?.color === color,
                  }}
                >
                  {pockets.find((pocket) => pocket.id === colorPickerPocketId)?.color === color && (
                    <Ionicons name="checkmark" size={22} color="#FFFFFF" />
                  )}
                </TouchableOpacity>
              ))}
            </View>
            <Text style={styles.analyticsMutedText}>
              Warna tetap mengikuti sumber dana saat urutannya diubah.
            </Text>
            <TouchableOpacity
              style={[styles.secondaryBtn, { marginTop: 10 }]}
              onPress={() => setColorPickerPocketId(null)}
            >
              <Text style={styles.secondaryBtnText}>Tutup</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <Modal
        visible={showPocketManagerModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowPocketManagerModal(false)}
      >
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxHeight: '86%' }]}>
            <Text style={styles.modalTitle}>Kelola Sumber Dana</Text>
            <Text style={styles.mutedText}>
              Sumber dana yang memiliki riwayat transaksi atau dipakai target tidak dapat dihapus.
            </Text>
            <ScrollView
              style={{ flexShrink: 1, marginTop: 8 }}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              {pockets.filter((pocket) => !pocket.isArchived).map((pocket) => (
                <View key={pocket.id} style={styles.pocketManagerItem}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.settingsRowTitle}>{pocket.name}</Text>
                    <Text style={styles.settingsRowSub}>
                      {pocket.type} · Saldo {formatRp(balances[pocket.id] ?? 0)}
                    </Text>
                  </View>
                  <View style={styles.pocketManagerActions}>
                    <TouchableOpacity
                      style={styles.pocketManagerBalanceButton}
                      onPress={() => {
                        setEditingPocketId(null);
                        setReconcilePocketId(pocket.id);
                        setReconcileActualText(formatDigits(String(Math.max(0, balances[pocket.id] ?? 0))));
                        setPocketEditorError('');
                        setReturnToPocketManagerAfterEdit(true);
                        setShowPocketManagerModal(false);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`Ubah saldo ${pocket.name}`}
                    >
                      <Text style={styles.pocketManagerBalanceText}>Ubah saldo</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.pocketManagerDeleteButton}
                      onPress={() => requestPocketDelete(pocket.id)}
                      accessibilityRole="button"
                      accessibilityLabel={`Hapus Sumber Dana ${pocket.name}`}
                    >
                      <Ionicons name="trash-outline" size={18} color="#B91C1C" />
                    </TouchableOpacity>
                  </View>
                </View>
              ))}
            </ScrollView>
            <TouchableOpacity
              style={[styles.secondaryBtn, { marginTop: 10 }]}
              onPress={() => {
                setNewPocketType('CASH');
                setNewPocketName('');
                setNewPocketBalance('0');
                setShowPocketManagerModal(false);
                setShowAddPocketModal(true);
              }}
            >
              <Text style={styles.secondaryBtnText}>Tambah Sumber Dana</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.secondaryBtn, { marginTop: 8 }]}
              onPress={() => setShowPocketManagerModal(false)}
            >
              <Text style={styles.secondaryBtnText}>Tutup</Text>
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Modal Onboarding Pertama Kali */}
      <Modal visible={showOnboarding && !showIntroSplash && !isLocked} transparent animationType="fade">
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={styles.modalBackdrop}>
          <View style={{ width: '100%', maxHeight: '88%', alignSelf: 'center' }}>
          <View style={[styles.modalCard, { maxHeight: '100%' }]}>
            <ScrollView style={{ flexShrink: 1 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            <Text style={styles.modalTitle}>Atur Kondisi Keuangan Saat Ini</Text>
            <Text style={styles.mutedText}>
              Masukkan saldo awal Anda agar DanaLoka langsung akurat. Anda juga bisa mengaturnya nanti.
            </Text>
            <Text style={[styles.miniLabel, { marginTop: 10 }]}>Rekening Utama (Bank)</Text>
            <TextInput
              style={styles.input}
              placeholder="Contoh: 1.500.000"
              placeholderTextColor="#64748B"
              keyboardType="numeric"
              value={obBank}
              onChangeText={(v) => setObBank(formatDigits(v))}
            />
            <Text style={styles.miniLabel}>E-Wallet Utama (Contoh: ShopeePay dll.)</Text>
            <TextInput
              style={styles.input}
              placeholder="Contoh: 250.000"
              placeholderTextColor="#64748B"
              keyboardType="numeric"
              value={obEwallet}
              onChangeText={(v) => setObEwallet(formatDigits(v))}
            />
            <Text style={styles.miniLabel}>Dompet Tunai (Cash)</Text>
            <TextInput
              style={styles.input}
              placeholder="Contoh: 100.000"
              placeholderTextColor="#64748B"
              keyboardType="numeric"
              value={obCash}
              onChangeText={(v) => setObCash(formatDigits(v))}
            />
            <Text style={styles.miniLabel}>Target Budget Harian (Opsional)</Text>
            <TextInput
              style={styles.input}
              placeholder="Contoh: 50.000"
              placeholderTextColor="#64748B"
              keyboardType="numeric"
              value={obBudget}
              onChangeText={(v) => setObBudget(formatDigits(v))}
            />
            </ScrollView>
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
              <TouchableOpacity style={[styles.secondaryBtn, { flex: 1 }]} onPress={() => handleCompleteOnboarding(true)}>
                <Text style={styles.secondaryBtnText}>Atur Nanti</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.primaryBtn, { flex: 1.4 }]} onPress={() => handleCompleteOnboarding(false)}>
                <Text style={styles.primaryBtnText}>Mulai Sekarang</Text>
              </TouchableOpacity>
            </View>
          </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Modal Notifikasi / Atur Jam Pengingat */}
      <Modal visible={showNotifModal} transparent animationType="fade" onRequestClose={closeReminderModal}>
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxHeight: '88%' }]}>
            <ScrollView style={{ flexShrink: 1 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            <Text style={styles.modalTitle}>Pengingat Catat Harian</Text>
              {reminderOn && (
                <View style={{ backgroundColor: '#ECFDF5', borderColor: '#10B981', borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, marginBottom: 8 }}>
                  <Text style={{ color: '#065F46', fontSize: 14, fontWeight: '600' }}>
                    {`Aktif setiap hari pukul ${reminderTime || `${pad2(reminderHour)}:${pad2(reminderMinute)}`}`}
                  </Text>
                </View>
              )}
            <Text style={styles.mutedText}>
              Pilih waktu yang nyaman. DanaLoka akan mengingatkan Anda untuk mencatat pemasukan dan pengeluaran hari ini.
            </Text>
            {!reminderOn && <Text style={styles.mutedText}>Pengingat harian sedang nonaktif.</Text>}
            <View style={[styles.row, { flexWrap: 'wrap', marginTop: 10 }]}>
              {['19:00', '20:00', '20:30', '21:00', '22:00'].map((t) => (
                <TouchableOpacity
                  key={t}
                  style={[styles.chip, reminderTime === t && styles.chipActive]}
                  onPress={() => updateReminderTime(t)}
                >
                  <Text style={[styles.chipText, reminderTime === t && styles.chipTextActive]}>{t}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <TextInput
              style={styles.input}
              placeholder="Atau ketik jam manual (HH:MM)"
              placeholderTextColor="#64748B"
              value={reminderTime}
              onChangeText={updateReminderTime}
            />
            </ScrollView>
            <View style={{ gap: 8, marginTop: 6 }}>
              <TouchableOpacity
                style={[styles.primaryBtn, reminderOn && { backgroundColor: '#15803D' }]}
                onPress={() => void (async () => {
                  const attempt = ++reminderSaveAttemptRef.current;
                  const saved = await applyReminderSchedule(reminderTime, true);
                  if (saved && attempt === reminderSaveAttemptRef.current) {
                    reminderCloseTimerRef.current = setTimeout(() => {
                      setShowNotifModal(false);
                      reminderCloseTimerRef.current = null;
                    }, 1200);
                  }
                })()}
              >
                <Text style={styles.primaryBtnText}>
                  {reminderOn ? 'Perbarui Jadwal (' + reminderTime + ')' : 'Aktifkan Pengingat'}
                </Text>
              </TouchableOpacity>
              {reminderOn && (
                <TouchableOpacity
                  style={[styles.secondaryBtn, { backgroundColor: '#FEE2E2' }]}
                  onPress={() => void applyReminderSchedule(reminderTime, false)}
                >
                  <Text style={[styles.secondaryBtnText, { color: '#B91C1C' }]}>Matikan Pengingat</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity style={styles.secondaryBtn} onPress={closeReminderModal}>
                <Text style={styles.secondaryBtnText}>Tutup</Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Modal Bottom Sheet Catat Transaksi */}
      <Modal visible={showTxModal} transparent animationType="slide">
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={styles.sheetBackdrop}>
          <View style={[styles.sheetCard, { maxHeight: '88%' }]}>
            <ScrollView
              style={{ flexShrink: 1 }}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              <Text style={styles.modalTitle}>
                {txType === 'EXPENSE' ? 'Catat Pengeluaran' : txType === 'INCOME' ? 'Catat Pemasukan' : 'Catat Pindah'}
              </Text>
              <Text style={styles.miniLabel}>Nominal (Rp)</Text>
              <TextInput
                style={[styles.input, focusedTxField === 'amount' && styles.inputFocused]}
                placeholder="Contoh: 25.000"
                placeholderTextColor="#64748B"
                keyboardType="numeric"
                value={txAmount}
                onChangeText={(val) => setTxAmount(formatDigits(val))}
                onFocus={() => setFocusedTxField('amount')}
                onBlur={() => setFocusedTxField(null)}
                selectionColor="#0F766E"
              />
              <Text style={styles.miniLabel}>Catatan singkat</Text>
              <TextInput
                style={[styles.input, focusedTxField === 'note' && styles.inputFocused]}
                placeholder="Catatan singkat"
                placeholderTextColor="#64748B"
                value={txNote}
                onChangeText={setTxNote}
                onFocus={() => setFocusedTxField('note')}
                onBlur={() => setFocusedTxField(null)}
                selectionColor="#0F766E"
              />
              <Text style={styles.miniLabel}>Tanggal transaksi:</Text>
              <TouchableOpacity
                style={styles.datePickButton}
                onPress={() => openCalendar('transaction')}
                accessibilityRole="button"
                accessibilityLabel={`Pilih tanggal transaksi, saat ini ${parseDateKey(txDate).toLocaleDateString('id-ID')}`}
              >
                <Text style={styles.datePickLabel}>Tanggal dicatat</Text>
                <Text style={styles.datePickValue}>
                  {parseDateKey(txDate).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' })}
                </Text>
              </TouchableOpacity>
              <Text style={styles.miniLabel}>Kategori:</Text>
              <View style={styles.txCategoryRow}>
                {txType === 'TRANSFER' ? (
                  <View
                    style={[styles.txCategorySelect, styles.txCategoryLocked]}
                    accessible
                    accessibilityLabel="Kategori tetap: Pindah antar akun"
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={styles.txCategoryMode}>Tetap</Text>
                      <Text style={styles.txCategoryValue}>Pindah antar akun</Text>
                    </View>
                    <Ionicons name="lock-closed-outline" size={17} color="#64748B" />
                  </View>
                ) : (
                  <>
                    <TouchableOpacity
                      style={styles.txCategorySelect}
                      onPress={() => {
                        setShowTxCategoryOptions((visible) => !visible);
                        setShowTxCustomCategory(false);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`Kategori dipilih: ${predictedCategory}`}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={styles.txCategoryMode}>{txCategoryOverride ? 'Manual' : 'Otomatis'}</Text>
                        <Text style={styles.txCategoryValue} numberOfLines={1}>{predictedCategory}</Text>
                      </View>
                      <Ionicons name={showTxCategoryOptions ? 'chevron-up' : 'chevron-down'} size={18} color="#475569" />
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.txCustomButton}
                      onPress={() => {
                        const showing = !showTxCustomCategory;
                        setShowTxCustomCategory(showing);
                        setShowTxCategoryOptions(false);
                        if (showing) setTxCustomCategory(String(predictedCategory));
                      }}
                      accessibilityRole="button"
                    >
                      <Ionicons name="create-outline" size={16} color="#0F3D3E" />
                      <Text style={styles.txCustomButtonText}>{showTxCustomCategory ? 'Selesai' : 'Edit / Custom'}</Text>
                    </TouchableOpacity>
                  </>
                )}
              </View>
              {txType !== 'TRANSFER' && showTxCategoryOptions && (
                <View style={styles.txCategoryOptions}>
                  <View style={styles.txCategoryOptionsHeader}>
                    <Text style={styles.txCategoryOptionsTitle}>Pilih kategori</Text>
                    <TouchableOpacity
                      style={styles.txCategoryManageButton}
                      onPress={() => {
                        setPendingCategoryDelete(null);
                        setReturnToTxAfterCategoryManager(showTxModal);
                        setCategoryManagementType(txType === 'INCOME' ? 'INCOME' : 'EXPENSE');
                        setShowTxModal(false);
                        setShowCategoryModal(true);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel="Kelola kategori"
                    >
                      <Ionicons name="settings-outline" size={14} color="#0F766E" />
                      <Text style={styles.txCategoryManageText}>Kelola</Text>
                    </TouchableOpacity>
                  </View>
                  <ScrollView nestedScrollEnabled style={{ maxHeight: 160 }} showsVerticalScrollIndicator={false}>
                    <TouchableOpacity
                      style={styles.txCategoryOption}
                      onPress={() => {
                        setTxCategoryOverride(null);
                        setShowTxCategoryOptions(false);
                      }}
                    >
                      <Text style={styles.txCategoryOptionText}>Otomatis</Text>
                      {!txCategoryOverride && <Ionicons name="checkmark" size={16} color="#0F766E" />}
                    </TouchableOpacity>
                    {categories.map((cat) => (
                      <TouchableOpacity
                        key={cat}
                        style={styles.txCategoryOption}
                        onPress={() => {
                          setTxCategoryOverride(cat as TransactionCategory);
                          setTxCustomCategory('');
                          setShowTxCustomCategory(false);
                          setShowTxCategoryOptions(false);
                        }}
                      >
                        <Text style={styles.txCategoryOptionText}>{cat}</Text>
                        {predictedCategory === cat && <Ionicons name="checkmark" size={16} color="#0F766E" />}
                      </TouchableOpacity>
                    ))}
                    {categories.length === 0 && (
                      <Text style={[styles.txCategoryOptionText, { paddingVertical: 12 }]}>
                        Belum ada kategori tersimpan. Ketuk Kelola untuk menambahkan.
                      </Text>
                    )}
                  </ScrollView>
                </View>
              )}
              {txType !== 'TRANSFER' && showTxCustomCategory && (
                <>
                  <Text style={styles.miniLabel}>Nama kategori manual</Text>
                  <TextInput
                    style={[styles.input, focusedTxField === 'category' && styles.inputFocused]}
                    placeholder="Ketik nama kategori"
                    placeholderTextColor="#64748B"
                    value={txCustomCategory}
                    maxLength={40}
                    onFocus={() => setFocusedTxField('category')}
                    onBlur={() => setFocusedTxField(null)}
                    selectionColor="#0F766E"
                    onChangeText={(value) => {
                      setTxCustomCategory(value);
                      setTxCategoryOverride(value.trim() ? value.trim() as TransactionCategory : null);
                    }}
                  />
                </>
              )}
              <Text style={styles.miniLabel}>Sumber Dana:</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 10 }}>
                {pockets.map((p) => (
                  <TouchableOpacity
                    key={p.id}
                    style={[styles.chip, txPocketId === p.id && styles.chipActive, { marginRight: 6 }]}
                    onPress={() => handleSourcePocketSelect(p.id)}
                  >
                    <Text style={[styles.chipText, txPocketId === p.id && styles.chipTextActive]}>{p.name}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
              {txType === 'TRANSFER' && (
                <>
                  <Text style={styles.miniLabel}>Tujuan Dana:</Text>
                  {pockets.length > 1 ? (
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 10 }}>
                      {pockets.filter((p) => p.id !== txPocketId).map((p) => (
                        <TouchableOpacity
                          key={p.id}
                          style={[styles.chip, txToPocketId === p.id && styles.chipActive, { marginRight: 6 }]}
                          onPress={() => setTxToPocketId(p.id)}
                        >
                          <Text style={[styles.chipText, txToPocketId === p.id && styles.chipTextActive]}>{p.name}</Text>
                        </TouchableOpacity>
                      ))}
                    </ScrollView>
                  ) : (
                    <Text style={styles.mutedText}>Tambahkan sumber dana lain agar saldo bisa dipindahkan.</Text>
                  )}
                  <Text style={styles.miniLabel}>Biaya admin (opsional)</Text>
                  <TextInput
                    style={[styles.input, focusedTxField === 'fee' && styles.inputFocused]}
                    placeholder="Contoh: 2.500"
                    placeholderTextColor="#64748B"
                    keyboardType="numeric"
                    value={txAdminFee}
                    onChangeText={(val) => setTxAdminFee(formatDigits(val))}
                    onFocus={() => setFocusedTxField('fee')}
                    onBlur={() => setFocusedTxField(null)}
                    selectionColor="#0F766E"
                  />
                </>
              )}
            </ScrollView>
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
                <TouchableOpacity
                  style={[styles.secondaryBtn, { flex: 1 }]}
                  onPress={() => {
                    setShowTxModal(false);
                    setShowTxCategoryOptions(false);
                    setShowTxCustomCategory(false);
                  }}
                >
                  <Text style={styles.secondaryBtnText}>Batal</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[styles.primaryBtn, { flex: 2 }]} onPress={handleAddTransaction}>
                  <Text style={styles.primaryBtnText}>Simpan</Text>
                </TouchableOpacity>
              </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Modal Tambah Sumber Dana */}
      <Modal visible={showAddPocketModal} transparent animationType="slide">
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={styles.sheetBackdrop}>
          <View style={[styles.sheetCard, { maxHeight: '88%' }]}>
            <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            <Text style={styles.modalTitle}>Tambah Sumber Dana</Text>
            <TextInput
              style={styles.input}
              placeholder="Nama sumber dana (misal: Tabungan Darurat)"
              placeholderTextColor="#64748B"
              value={newPocketName}
              onChangeText={setNewPocketName}
            />
            <TextInput
              style={styles.input}
              placeholder="Saldo awal (Rp)"
              placeholderTextColor="#64748B"
              keyboardType="numeric"
              value={newPocketBalance}
              onChangeText={(val) => setNewPocketBalance(formatDigits(val))}
            />
            <View style={styles.row}>
              {(['BANK', 'EWALLET', 'CASH', 'SAVINGS'] as PocketType[]).map((pt) => (
                <TouchableOpacity
                  key={pt}
                  style={[styles.chip, newPocketType === pt && styles.chipActive]}
                  onPress={() => setNewPocketType(pt)}
                >
                  <Text style={[styles.chipText, newPocketType === pt && styles.chipTextActive]}>{pt}</Text>
                </TouchableOpacity>
              ))}
            </View>
            </ScrollView>
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
              <TouchableOpacity style={[styles.secondaryBtn, { flex: 1 }]} onPress={() => setShowAddPocketModal(false)}>
                <Text style={styles.secondaryBtnText}>Batal</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.primaryBtn, { flex: 2 }]} onPress={handleAddPocket}>
                <Text style={styles.primaryBtnText}>Tambahkan</Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <Modal
        visible={showPrivacyModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowPrivacyModal(false)}
      >
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxHeight: '88%' }]}>
            <Text style={styles.modalTitle}>Privasi Data Lokal</Text>
            <ScrollView style={{ flexShrink: 1 }} showsVerticalScrollIndicator={false}>
              <Text style={styles.bodyText}>
                Data sumber dana, saldo, mutasi, kategori, budget, target, dan profil pemilik disimpan di perangkat. DanaLoka tidak mengirimkannya ke server cloud dan tidak menampilkan iklan.
              </Text>
              <Text style={[styles.bodyText, { marginTop: 8 }]}>
                Pengingat harian menggunakan notifikasi pada perangkat yang mendukung.
              </Text>
              <Text style={[styles.bodyText, { marginTop: 8 }]}>
                Backup JSON hanya dibuat saat Anda memilih ekspor. File backup yang tersimpan di luar aplikasi tidak ikut dihapus saat reset.
              </Text>
              <Text style={[styles.mutedText, { marginTop: 8 }]}>
                Estimasi arus kas merupakan alat bantu pencatatan pribadi, bukan nasihat keuangan berizin.
              </Text>
            </ScrollView>
            <TouchableOpacity
              style={[styles.secondaryBtn, { marginTop: 12 }]}
              onPress={() => setShowPrivacyModal(false)}
            >
              <Text style={styles.secondaryBtnText}>Tutup</Text>
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <Modal
        visible={showResetConfirmModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowResetConfirmModal(false)}
      >
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Reset Semua Data?</Text>
            <Text style={styles.bodyText}>
              Anda yakin ingin menghapus data lokal DanaLoka di perangkat ini? Tindakan ini tidak dapat dibatalkan.
            </Text>
            <Text style={[styles.mutedText, { marginTop: 8 }]}>
              Saldo, sumber dana, mutasi, kategori, budget, target, nama pemilik, pengingat, dan PIN aplikasi akan dihapus. File backup JSON yang pernah diekspor tidak ikut terhapus.
            </Text>
            {resetError ? <Text style={styles.validationText}>{resetError}</Text> : null}
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 14 }}>
              <TouchableOpacity
                style={[styles.secondaryBtn, { flex: 1 }]}
                onPress={() => setShowResetConfirmModal(false)}
              >
                <Text style={styles.secondaryBtnText}>Batal</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.primaryBtn, { flex: 1.4, backgroundColor: '#B91C1C' }]}
                onPress={() => void handleResetAllData()}
              >
                <Text style={styles.primaryBtnText}>Yakin, reset data</Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <Modal
        visible={pendingPocketDeleteId !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setPendingPocketDeleteId(null)}
      >
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Hapus Sumber Dana?</Text>
            <Text style={styles.bodyText}>
              Sumber Dana {pockets.find((pocket) => pocket.id === pendingPocketDeleteId)?.name ?? ''} akan dihapus permanen.
            </Text>
            <Text style={[styles.mutedText, { marginTop: 8 }]}>
              Saldo saat ini {formatRp(balances[pendingPocketDeleteId ?? ''] ?? 0)} juga akan hilang. Tindakan ini tidak dapat dibatalkan. Sumber Dana dengan transaksi atau target terkait tidak dapat dihapus.
            </Text>
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 14 }}>
              <TouchableOpacity
                style={[styles.secondaryBtn, { flex: 1 }]}
                onPress={() => setPendingPocketDeleteId(null)}
              >
                <Text style={styles.secondaryBtnText}>Batal</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.primaryBtn, { flex: 1, backgroundColor: '#B91C1C' }]}
                onPress={handleConfirmDeletePocket}
              >
                <Text style={styles.primaryBtnText}>Hapus Sumber Dana</Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <Modal
        visible={pendingGoalDeleteId !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setPendingGoalDeleteId(null)}
      >
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Hapus target?</Text>
            <Text style={styles.bodyText}>
              Target ini akan dihapus, tetapi sumber dana dan saldonya tetap tersimpan.
            </Text>
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 14 }}>
              <TouchableOpacity
                style={[styles.secondaryBtn, { flex: 1 }]}
                onPress={() => setPendingGoalDeleteId(null)}
              >
                <Text style={styles.secondaryBtnText}>Batal</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.primaryBtn, { flex: 1, backgroundColor: '#B91C1C' }]}
                onPress={handleConfirmDeleteGoal}
              >
                <Text style={styles.primaryBtnText}>Hapus Target</Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Modal Kelola Kategori */}
      <Modal visible={showCategoryModal} transparent animationType="fade">
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.modalBackdrop}>
          <View style={{ width: '100%', maxHeight: '88%', alignSelf: 'center' }}>
            <View style={[styles.modalCard, { maxHeight: '100%' }]}>
              <ScrollView style={{ flexShrink: 1 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
              <Text style={styles.categoryModalTitle}>
                Kategori {categoryManagementType === 'INCOME' ? 'Pemasukan' : 'Pengeluaran'}
              </Text>
              <Text style={styles.categoryModalIntro}>
                Pilihan kategori pemasukan dan pengeluaran dikelola terpisah.
              </Text>
              <View style={[styles.categoryTypeTabs, { marginBottom: 12 }]}>
                {([
                  ['EXPENSE', 'Pengeluaran'],
                  ['INCOME', 'Pemasukan'],
                ] as const).map(([type, label]) => (
                  <TouchableOpacity
                    key={type}
                    style={[
                      styles.categoryTypeTab,
                      categoryManagementType === type && styles.categoryTypeTabActive,
                    ]}
                    onPress={() => {
                      setCategoryManagementType(type);
                      setEditingCategory(null);
                      setPendingCategoryDelete(null);
                    }}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: categoryManagementType === type }}
                  >
                    <Text
                      style={[
                        styles.categoryTypeTabText,
                        categoryManagementType === type && styles.categoryTypeTabTextActive,
                      ]}
                    >
                      {label}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
              <Text style={styles.categoryFieldLabel}>Tambah kategori</Text>
              <View style={styles.categoryAddRow}>
                <TextInput
                  style={[styles.input, styles.categoryNameInput]}
                  placeholder="Misalnya, Hewan peliharaan"
                  placeholderTextColor="#64748B"
                  value={newCatName}
                  maxLength={40}
                  onChangeText={setNewCatName}
                />
                <TouchableOpacity
                  style={[styles.categoryAddButton, !newCatName.trim() && { opacity: 0.55 }]}
                  disabled={!newCatName.trim()}
                  onPress={() => void handleAddCategory()}
                  accessibilityRole="button"
                  accessibilityLabel="Tambah kategori"
                >
                  <Ionicons name="add" size={18} color="#FFFFFF" />
                  <Text style={styles.categoryAddButtonText}>Tambah</Text>
                </TouchableOpacity>
              </View>
              <ScrollView style={styles.categoryList} keyboardShouldPersistTaps="handled">
                {categoryManagementCategories.length === 0 && (
                  <Text style={styles.categoryEmptyState}>
                    Belum ada kategori. Tambahkan kategori yang Anda inginkan di atas.
                  </Text>
                )}
                {categoryManagementCategories.map((category) => {
                  const isConfirmingDelete = pendingCategoryDelete === category;
                  return (
                    <View key={category} style={styles.categoryItem}>
                      <View style={styles.categoryItemHeader}>
                        {editingCategory === category ? (
                          <TextInput
                            style={[styles.input, { flex: 1, marginBottom: 0, paddingVertical: 8 }]}
                            value={editCategoryName}
                            onChangeText={setEditCategoryName}
                            maxLength={40}
                            accessibilityLabel={`Ubah nama kategori ${category}`}
                          />
                        ) : <Text style={styles.categoryName}>{category}</Text>}
                        {editingCategory === category ? (
                          <TouchableOpacity
                            style={styles.categoryEditButton}
                            onPress={() => void handleRenameCategory(category)}
                            accessibilityRole="button"
                            accessibilityLabel={`Simpan nama kategori ${category}`}
                          >
                            <Ionicons name="checkmark" size={16} color="#0F766E" />
                          </TouchableOpacity>
                        ) : (
                          <TouchableOpacity
                            style={styles.categoryEditButton}
                            onPress={() => {
                              setEditingCategory(category);
                              setEditCategoryName(category);
                              setPendingCategoryDelete(null);
                            }}
                            accessibilityRole="button"
                            accessibilityLabel={`Ubah kategori ${category}`}
                          >
                            <Ionicons name="pencil-outline" size={15} color="#0F766E" />
                          </TouchableOpacity>
                        )}
                        <TouchableOpacity
                          style={styles.categoryDeleteButton}
                          onPress={() => setPendingCategoryDelete(isConfirmingDelete ? null : category)}
                          accessibilityRole="button"
                          accessibilityLabel={`Hapus kategori ${category}`}
                        >
                          <Ionicons name="trash-outline" size={15} color="#B42318" />
                          <Text style={styles.categoryDeleteButtonText}>Hapus</Text>
                        </TouchableOpacity>
                      </View>
                      {editingCategory === category && (
                        <TouchableOpacity
                          style={{ alignSelf: 'flex-end', paddingVertical: 5, paddingHorizontal: 8 }}
                          onPress={() => {
                            setEditingCategory(null);
                            setEditCategoryName('');
                          }}
                        >
                          <Text style={styles.categoryCancelButtonText}>Batal ubah</Text>
                        </TouchableOpacity>
                      )}
                      {isConfirmingDelete && (
                        <View style={styles.categoryConfirmCard}>
                          <Text style={styles.categoryConfirmTitle}>Hapus “{category}”?</Text>
                          <Text style={styles.categoryConfirmCopy}>
                            Draft aktif akan dialihkan ke pilihan yang aman. Riwayat transaksi tetap tersimpan.
                          </Text>
                          <View style={styles.categoryConfirmActions}>
                            <TouchableOpacity
                              style={[styles.categoryConfirmButton, styles.categoryCancelButton]}
                              onPress={() => setPendingCategoryDelete(null)}
                              accessibilityRole="button"
                              accessibilityLabel={`Batalkan hapus kategori ${category}`}
                            >
                              <Text style={styles.categoryCancelButtonText}>Batal</Text>
                            </TouchableOpacity>
                            <TouchableOpacity
                              style={[styles.categoryConfirmButton, styles.categoryDeleteConfirmButton]}
                              onPress={() => void handleConfirmDeleteCategory(category)}
                              accessibilityRole="button"
                              accessibilityLabel={`Konfirmasi hapus kategori ${category}`}
                            >
                              <Text style={styles.categoryDeleteConfirmText}>Hapus</Text>
                            </TouchableOpacity>
                          </View>
                        </View>
                      )}
                    </View>
                  );
                })}
              </ScrollView>
              </ScrollView>
              <TouchableOpacity
                style={styles.categoryDoneButton}
                onPress={() => {
                  setShowCategoryModal(false);
                  if (returnToTxAfterCategoryManager) {
                    setReturnToTxAfterCategoryManager(false);
                    setShowTxModal(true);
                  }
                }}
              >
                <Text style={styles.categoryDoneButtonText}>Selesai</Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <Modal visible={showPinSetupModal} transparent animationType="fade" onRequestClose={() => setShowPinSetupModal(false)}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxHeight: '88%' }]}>
            <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
              <View style={styles.pinModalHeader}>
                <View style={styles.pinModalIcon}>
                  <Ionicons name="lock-closed" size={20} color="#0F3D3E" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.modalTitle}>{savedPinHash ? 'Kelola PIN Aplikasi' : 'Atur PIN Aplikasi'}</Text>
                  <Text style={styles.mutedText}>Gunakan 4–6 digit untuk membuka kunci aplikasi.</Text>
                </View>
              </View>
              {savedPinHash && !pinChangeVerified ? (
                <>
                  <Text style={styles.miniLabel}>Verifikasi PIN lama sebelum mengubah pengaturan keamanan</Text>
                  <View style={styles.pinInputRow}>
                    <Ionicons name="keypad-outline" size={18} color="#64748B" />
                    <TextInput
                      style={styles.pinInput}
                      placeholder="PIN lama"
                      placeholderTextColor="#94A3B8"
                      keyboardType={Platform.OS === 'web' ? 'numeric' : 'number-pad'}
                      secureTextEntry
                      maxLength={6}
                      value={currentPinInput}
                      accessibilityLabel="PIN lama untuk verifikasi"
                      onChangeText={(value) => {
                        setCurrentPinInput(value.replace(/[^0-9]/g, ''));
                        setPinSetupError('');
                      }}
                    />
                    <Text style={styles.pinCounter}>{currentPinInput.length}/6</Text>
                  </View>
                </>
              ) : (
                <>
                  <View style={styles.pinInputRow}>
                    <Ionicons name="keypad-outline" size={18} color="#64748B" />
                    <TextInput
                      style={styles.pinInput}
                      placeholder="PIN baru"
                      placeholderTextColor="#94A3B8"
                      keyboardType={Platform.OS === 'web' ? 'numeric' : 'number-pad'}
                      secureTextEntry
                      maxLength={6}
                      value={newPinInput}
                      accessibilityLabel="PIN aplikasi baru, 4 sampai 6 digit"
                      onChangeText={(value) => {
                        setNewPinInput(value.replace(/[^0-9]/g, ''));
                        setPinSetupError('');
                      }}
                    />
                    <Text style={styles.pinCounter}>{newPinInput.length}/6</Text>
                  </View>
                  <View style={styles.biometricOption}>
                    <View style={styles.biometricIcon}>
                      <Ionicons name="finger-print" size={22} color="#0F766E" />
                    </View>
                    <View style={{ flex: 1, paddingRight: 8 }}>
                      <Text style={styles.biometricTitle}>Buka dengan biometrik</Text>
                      <Text style={styles.biometricDescription}>
                        {Platform.OS === 'web'
                          ? 'Biometrik tidak tersedia di browser. Gunakan PIN aplikasi.'
                          : Platform.OS === 'android'
                            ? 'Gunakan sidik jari atau biometrik perangkat di APK.'
                            : 'Biometrik tidak tersedia di platform ini. Gunakan PIN aplikasi.'}
                      </Text>
                    </View>
                    <Switch
                      value={biometricEnabled}
                      disabled={Platform.OS !== 'android' || !savedPinHash}
                      onValueChange={(enabled) => void handleBiometricToggle(enabled)}
                      trackColor={{ false: '#CBD5E1', true: '#99F6E4' }}
                      thumbColor={biometricEnabled ? '#0F766E' : '#F8FAFC'}
                      accessibilityLabel="Aktifkan kunci biometrik"
                    />
                  </View>
                </>
              )}
              {pinSetupError ? <Text style={styles.validationText}>{pinSetupError}</Text> : null}
            </ScrollView>
            <View style={{ gap: 8, marginTop: 12 }}>
              {savedPinHash && !pinChangeVerified ? (
                <TouchableOpacity style={styles.primaryBtn} onPress={verifyCurrentPin}>
                  <Text style={styles.primaryBtnText}>Verifikasi PIN Lama</Text>
                </TouchableOpacity>
              ) : (
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  {savedPinHash && (
                    <TouchableOpacity
                      style={[styles.secondaryBtn, { flex: 1, backgroundColor: '#FEE2E2' }]}
                      onPress={async () => {
                        if (!pinChangeVerified) return;
                        await AsyncStorage.multiRemove(['@danaloka_pin_hash_v1', '@danaloka_bio_v1']);
                        setSavedPinHash(null);
                        setBiometricEnabled(false);
                        setIsLocked(false);
                        setCurrentPinInput('');
                        setNewPinInput('');
                        setPinSetupError('');
                        setShowPinSetupModal(false);
                        notify('PIN aplikasi dihapus.');
                      }}
                    >
                      <Text style={[styles.secondaryBtnText, { color: '#B91C1C' }]}>Hapus PIN</Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity
                    style={[styles.primaryBtn, { flex: 1.5 }]}
                    onPress={async () => {
                      if (newPinInput.length < 4) {
                        setPinSetupError('PIN harus terdiri dari 4–6 digit.');
                        return;
                      }
                      if (savedPinHash && !pinChangeVerified) return;
                      const hash = hashPinLocal(newPinInput);
                      await AsyncStorage.setItem('@danaloka_pin_hash_v1', hash);
                      setSavedPinHash(hash);
                      setCurrentPinInput('');
                      setNewPinInput('');
                      setPinSetupError('');
                      setShowPinSetupModal(false);
                      notify('PIN aplikasi aktif.');
                    }}
                  >
                    <Text style={styles.primaryBtnText}>Simpan PIN</Text>
                  </TouchableOpacity>
                </View>
              )}
              <TouchableOpacity
                style={styles.secondaryBtn}
                onPress={() => {
                  setCurrentPinInput('');
                  setNewPinInput('');
                  setPinSetupError('');
                  setShowPinSetupModal(false);
                }}
              >
                <Text style={styles.secondaryBtnText}>Batal</Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <Modal visible={securityLoadFailed && !showIntroSplash} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.pinModalHeader}>
              <View style={[styles.pinModalIcon, { backgroundColor: '#FEE2E2' }]}>
                <Ionicons name="lock-closed" size={20} color="#B91C1C" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalTitle}>Keamanan Belum Siap</Text>
                <Text style={styles.mutedText}>
                  Pengaturan keamanan lokal gagal dimuat. Aplikasi tetap terkunci sampai dapat dicoba kembali.
                </Text>
              </View>
            </View>
            <TouchableOpacity style={styles.primaryBtn} onPress={() => void loadSecurityPreferences()}>
              <Text style={styles.primaryBtnText}>Coba Lagi</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Modal Lock Screen */}
      <Modal visible={!showIntroSplash && securityReady && isLocked && Boolean(savedPinHash)} transparent animationType="fade">
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={[styles.modalBackdrop, { backgroundColor: '#F4F5F7' }]}>
          <View style={styles.modalCard}>
            <View style={styles.pinModalHeader}>
              <View style={styles.pinModalIcon}>
                <Ionicons name="shield-checkmark" size={20} color="#0F3D3E" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalTitle}>DanaLoka Terkunci</Text>
                <Text style={styles.mutedText}>Masukkan PIN untuk membuka saldo dan mutasi.</Text>
              </View>
            </View>
            {biometricMessage ? <Text style={styles.securityHint}>{biometricMessage}</Text> : null}
            {Platform.OS === 'web' ? (
              <Text style={styles.securityHint}>Biometrik tidak tersedia di browser. Gunakan PIN aplikasi.</Text>
            ) : null}
            {Platform.OS === 'android' && biometricEnabled && (
              <TouchableOpacity style={styles.secondaryBtn} onPress={() => void authenticateWithBiometrics()}>
                <Text style={styles.secondaryBtnText}>Coba biometrik</Text>
              </TouchableOpacity>
            )}
            <View style={[styles.pinInputRow, { marginTop: 12 }]}>
              <Ionicons name="keypad-outline" size={18} color="#64748B" />
              <TextInput
                style={styles.pinInput}
                placeholder="PIN Anda"
                placeholderTextColor="#94A3B8"
                keyboardType={Platform.OS === 'web' ? 'numeric' : 'number-pad'}
                secureTextEntry
                maxLength={6}
                value={pinInput}
                accessibilityLabel="PIN untuk membuka DanaLoka"
                onChangeText={(v) => {
                  setPinInput(v.replace(/[^0-9]/g, ''));
                  setBiometricMessage('');
                }}
              />
              <Text style={styles.pinCounter}>{pinInput.length}/6</Text>
            </View>
            <TouchableOpacity
              style={[styles.primaryBtn, { marginTop: 10 }]}
              onPress={() => {
                if (hashPinLocal(pinInput) === savedPinHash) {
                  setPinInput('');
                  setIsLocked(false);
                  setBiometricMessage('');
                } else {
                  setBiometricMessage('PIN tidak sesuai. Periksa kembali lalu coba lagi.');
                }
              }}
            >
              <Text style={styles.primaryBtnText}>Buka Kunci</Text>
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <Modal visible={showAccountFilterModal} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Pilih Akun & Dompet</Text>
            <TouchableOpacity
              style={[
                styles.secondaryBtn,
                { marginBottom: 6, backgroundColor: pocketFilter === 'ALL' ? '#0F3D3E' : '#F1F5F9' },
              ]}
              onPress={() => {
                setPocketFilter('ALL');
                setShowAccountFilterModal(false);
              }}
            >
              <Text style={{ color: pocketFilter === 'ALL' ? '#FFFFFF' : '#0F172A', fontWeight: '600' }}>
                Semua Akun
              </Text>
            </TouchableOpacity>
            {pockets.map((p) => (
              <TouchableOpacity
                key={p.id}
                style={[
                  styles.secondaryBtn,
                  { marginBottom: 6, backgroundColor: pocketFilter === p.id ? '#0F3D3E' : '#F1F5F9' },
                ]}
                onPress={() => {
                  setPocketFilter(p.id);
                  setShowAccountFilterModal(false);
                }}
              >
                <Text style={{ color: pocketFilter === p.id ? '#FFFFFF' : '#0F172A', fontWeight: '600' }}>
                  {p.name}
                </Text>
              </TouchableOpacity>
            ))}
            <TouchableOpacity
              style={[styles.secondaryBtn, { marginTop: 6 }]}
              onPress={() => setShowAccountFilterModal(false)}
            >
              <Text style={styles.secondaryBtnText}>Tutup</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <Modal visible={showPeriodFilterModal} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Pilih Periode</Text>
            {[
              { key: 'ALL', label: 'Semua Periode' },
              { key: 'WEEK', label: 'Minggu Ini' },
              { key: 'MONTH', label: 'Bulan Ini' },
              { key: 'YEAR', label: 'Tahun Ini' },
              { key: 'CUSTOM', label: 'Pilih Rentang' },
            ].map((item) => (
              <TouchableOpacity
                key={item.key}
                style={[
                  styles.secondaryBtn,
                  { marginBottom: 6, backgroundColor: periodFilter === item.key ? '#0F3D3E' : '#F1F5F9' },
                ]}
                onPress={() => {
                  setPeriodFilter(item.key as any);
                  setShowPeriodFilterModal(false);
                }}
              >
                <Text style={{ color: periodFilter === item.key ? '#FFFFFF' : '#0F172A', fontWeight: '600' }}>
                  {item.label}
                </Text>
              </TouchableOpacity>
            ))}
            <TouchableOpacity
              style={[styles.secondaryBtn, { marginTop: 6 }]}
              onPress={() => setShowPeriodFilterModal(false)}
            >
              <Text style={styles.secondaryBtnText}>Tutup</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <Modal
        visible={privacyCurtainVisible}
        transparent={false}
        animationType="none"
        onRequestClose={() => undefined}
      >
        <View style={styles.privacyCurtain}>
          <Text style={styles.privacyCurtainTitle}>DanaLoka</Text>
          <Text style={styles.privacyCurtainCopy}>Data keuangan Anda terlindungi.</Text>
        </View>
      </Modal>

      <Modal visible={showCalendarModal} transparent animationType="fade" onRequestClose={() => setShowCalendarModal(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>
              {calendarTarget === 'start'
                ? 'Pilih tanggal awal'
                : calendarTarget === 'end'
                ? 'Pilih tanggal akhir'
                : calendarTarget === 'goal'
                ? 'Tentukan tanggal target tercapai'
                : 'Pilih tanggal transaksi'}
            </Text>
            <View style={styles.calendarHeader}>
              <TouchableOpacity
                style={styles.calendarNavButton}
                onPress={() => setCalendarCursor((date) => new Date(date.getFullYear(), date.getMonth() - 1, 1))}
                accessibilityRole="button"
                accessibilityLabel="Bulan sebelumnya"
              >
                <Ionicons name="chevron-back" size={18} color="#0F3D3E" />
              </TouchableOpacity>
              <Text style={styles.calendarMonth}>{calendarCursor.toLocaleDateString('id-ID', { month: 'long', year: 'numeric' })}</Text>
              <TouchableOpacity
                style={styles.calendarNavButton}
                onPress={() => setCalendarCursor((date) => new Date(date.getFullYear(), date.getMonth() + 1, 1))}
                accessibilityRole="button"
                accessibilityLabel="Bulan berikutnya"
              >
                <Ionicons name="chevron-forward" size={18} color="#0F3D3E" />
              </TouchableOpacity>
            </View>
            <View style={styles.calendarGrid}>
              {['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'].map((day) => (
                <Text key={day} style={styles.calendarWeekday}>{day}</Text>
              ))}
              {calendarCells.map((cell, index) => cell ? (
                <TouchableOpacity
                  key={cell}
                  style={[
                    styles.calendarDay,
                    (cell === rangeStart || cell === rangeEnd || cell === selectedCalendarDate) && styles.calendarDaySelected,
                    isCalendarCellDisabled(cell) && styles.calendarDayDisabled,
                  ]}
                  onPress={() => selectCalendarDate(cell)}
                  disabled={isCalendarCellDisabled(cell)}
                  accessibilityRole="button"
                  accessibilityLabel={cell}
                  accessibilityState={{ selected: cell === rangeStart || cell === rangeEnd || cell === selectedCalendarDate, disabled: isCalendarCellDisabled(cell) }}
                >
                  <Text style={[
                    styles.calendarDayText,
                    (cell === rangeStart || cell === rangeEnd || cell === selectedCalendarDate) && styles.calendarDayTextSelected,
                    isCalendarCellDisabled(cell) && styles.calendarDayTextDisabled,
                  ]}>
                    {parseDateKey(cell).getDate()}
                  </Text>
                </TouchableOpacity>
              ) : <View key={`calendar-empty-${index}`} style={styles.calendarDay} />)}
            </View>
            <TouchableOpacity style={[styles.secondaryBtn, { marginTop: 12 }]} onPress={() => setShowCalendarModal(false)}>
              <Text style={styles.secondaryBtnText}>Batal</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Bottom Navigation Bar */}
      <View style={[
        styles.bottomNavWrap,
        activeTab === 'analytics' && styles.analyticsBottomNavWrap,
        { paddingBottom: insets.bottom + 8 },
      ]}>
        <View style={[styles.tabBar, activeTab === 'analytics' && styles.analyticsTabBar]}>
          {(
            [
              ['home', 'Beranda'],
              ['analytics', 'Analitik'],
              ['ledger', 'Mutasi'],
            ] as const
          ).map(([key, label]) => (
            <TouchableOpacity
              key={key}
              style={[
                styles.tabItem,
                activeTab === key && styles.tabItemActive,
                activeTab === 'analytics' && styles.analyticsTabItem,
                activeTab === 'analytics' && activeTab === key && styles.analyticsTabItemActive,
              ]}
              onPress={() => setActiveTab(key)}
            >
              <Text style={[
                styles.tabText,
                activeTab === 'analytics' && styles.analyticsTabText,
                activeTab === key && styles.tabTextActive,
              ]}>
                {label}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>
      </View>
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <SafeAreaProvider>
        <DanaLokaApp />
      </SafeAreaProvider>
    </ErrorBoundary>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    backgroundColor: Platform.OS === 'web' ? '#E5ECE9' : '#0F3D3E',
  },
  appFrame: {
    flex: 1,
    width: '100%',
    maxWidth: 540,
    alignSelf: 'center',
    marginVertical: Platform.OS === 'web' ? 12 : 0,
    backgroundColor: '#F4F5F7',
    borderRadius: Platform.OS === 'web' ? 18 : 0,
    borderWidth: Platform.OS === 'web' ? 1 : 0,
    borderColor: '#D5E0DC',
    shadowColor: '#0F3D3E',
    shadowOpacity: Platform.OS === 'web' ? 0.1 : 0,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: Platform.OS === 'web' ? 0 : 2,
  },
  header: {
    width: '100%',
    maxWidth: 540,
    alignSelf: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 22,
    paddingBottom: 14,
    paddingTop: 12,
    backgroundColor: '#0F3D3E',
  },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 10, marginLeft: 12 },
  badge: { color: '#A7F3D0', fontSize: 12, fontWeight: '700', letterSpacing: 0.6 },
  title: { color: '#FFFFFF', fontSize: 22, fontWeight: '800' },
  bellBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.14)',
    justifyContent: 'center',
    alignItems: 'center',
    flexShrink: 0,
  },
  bellBtnActive: { backgroundColor: 'rgba(167,243,208,0.28)' },
  bellIcon: { fontSize: 18 },
  toast: {
    backgroundColor: '#1A5F5A',
    marginTop: 9,
    marginHorizontal: 16,
    marginBottom: 8,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 10,
    width: '92%',
    maxWidth: 430,
    alignSelf: 'center',
  },
  toastError: { backgroundColor: '#B42318' },
  toastWarning: { backgroundColor: '#A15C00' },
  analyticsBody: { backgroundColor: '#F4F5F7', maxWidth: 480 },
  updateBanner: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 9, marginBottom: 14, borderRadius: 12, backgroundColor: '#E8F4F1', borderWidth: 1, borderColor: '#B7DCD1' },
  updateBannerText: { flex: 1, color: '#174B43', fontSize: 13, lineHeight: 16, fontWeight: '600' },
  updateBannerClose: { color: '#174B43', fontSize: 22, lineHeight: 24, fontWeight: '500', paddingHorizontal: 3 },
  analyticsPage: { gap: 12, paddingBottom: 8 },
  analyticsHeading: { color: '#0F172A', fontSize: 22, fontWeight: '800', marginBottom: 2 },
  analyticsSegments: {
    flexDirection: 'row',
    gap: 4,
    padding: 4,
    borderRadius: 13,
    backgroundColor: '#E8EFED',
    borderWidth: 1,
    borderColor: '#D8E2DF',
  },
  analyticsSegment: { flex: 1, minHeight: 40, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 3, borderRadius: 9 },
  analyticsSegmentActive: { backgroundColor: '#0F3D3E' },
  analyticsSegmentText: { color: '#475569', fontSize: 12, fontWeight: '700', textAlign: 'center' },
  analyticsSegmentTextActive: { color: '#FFFFFF' },
  analyticsCard: { backgroundColor: '#FFFFFF', borderColor: '#E2E8F0' },
  forecastSimulationLink: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', marginTop: 8, paddingVertical: 6 },
  disclosureHeader: { minHeight: 40, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  disclosureTitle: { color: '#0F172A', fontSize: 15, fontWeight: '800' },
  disclosureSummary: { color: '#64748B', fontSize: 12, lineHeight: 15, marginTop: 3 },
  disclosureContent: { marginTop: 10 },
  simulationAppliedLabel: { color: '#0F766E', fontSize: 12, fontWeight: '700', marginTop: 2, marginBottom: 8 },
  forecastDetailsToggle: { flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start', marginTop: 6, paddingVertical: 5 },
  forecastModalHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  analyticsCardTitle: { color: '#0F172A', fontSize: 15, fontWeight: '800', marginBottom: 6 },
  analyticsBodyText: { color: '#334155', fontSize: 14, marginBottom: 4 },
  analyticsMutedText: { color: '#64748B', fontSize: 13, lineHeight: 17, marginBottom: 5 },
  runwayExplanation: { color: '#64748B', fontSize: 13, lineHeight: 17, marginBottom: 8 },
  analyticsEmphasis: { color: '#0F172A', fontSize: 14, fontWeight: '800', fontVariant: ['tabular-nums'] },
  analyticsGoalAmount: { color: '#0F766E', fontSize: 18, fontWeight: '800', fontVariant: ['tabular-nums'] },
  analyticsRunwayBox: { flex: 1, backgroundColor: '#F4F7F6', borderRadius: 12, padding: 9, borderWidth: 1, borderColor: '#E2E8F0' },
  analyticsRunwayNumber: { color: '#0F766E', fontSize: 18, fontWeight: '800', fontVariant: ['tabular-nums'] },
  forecastEmptyText: { color: '#64748B', fontSize: 13, lineHeight: 16, paddingVertical: 8 },
  analyticsNotice: { backgroundColor: '#E8F4F1', padding: 10, borderRadius: 10, marginTop: 10 },
  analyticsChip: { backgroundColor: '#F1F5F9', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10, marginRight: 4, marginBottom: 4 },
  analyticsChipActive: { backgroundColor: '#0F3D3E' },
  analyticsChipText: { color: '#334155', fontSize: 14, fontWeight: '700' },
  analyticsInput: {
    minHeight: 42,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    paddingHorizontal: 11,
    paddingVertical: 9,
    fontSize: 14,
    color: '#0F172A',
    marginBottom: 8,
  },
  analyticsBarTrack: { height: 7, backgroundColor: '#E2E8F0', borderRadius: 4, overflow: 'hidden' },
  analyticsBarFill: { height: 7, backgroundColor: '#3B8E7E', borderRadius: 4 },
  analyticsBarFillExceeded: { backgroundColor: '#C2413A' },
  budgetCardHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 2 },
  savedGoalCard: { backgroundColor: '#F8FAFC', borderColor: '#E2E8F0', borderWidth: 1, borderRadius: 12, padding: 12, marginTop: 10 },
  goalProgressStatus: { color: '#334155', fontSize: 13, fontWeight: '700', marginTop: 6, marginBottom: 3 },
  goalPocketSelect: { minHeight: 54, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, backgroundColor: '#F8FAFC', borderColor: '#CBD5E1', borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, marginBottom: 7 },
  goalPocketSelectName: { color: '#334155', fontSize: 14, fontWeight: '700' },
  goalPocketSelectBalance: { color: '#64748B', fontSize: 12, marginTop: 3, fontVariant: ['tabular-nums'] },
  goalPocketDropdownList: { gap: 6, marginBottom: 8, padding: 8, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 10 },
  goalPocketAddButton: { minHeight: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10, borderRadius: 10, backgroundColor: '#E2E8F0' },
  goalPocketOption: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, backgroundColor: '#F8FAFC', borderColor: '#CBD5E1', borderWidth: 1, borderRadius: 10, paddingHorizontal: 11, paddingVertical: 10 },
  goalPocketOptionActive: { backgroundColor: '#E8F4F1', borderColor: '#0F766E' },
  goalPocketName: { flex: 1, color: '#334155', fontSize: 14, fontWeight: '700' },
  goalPocketNameActive: { color: '#0F3D3E' },
  goalPocketBalance: { color: '#64748B', fontSize: 13, fontVariant: ['tabular-nums'] },
  budgetSetupLink: { color: '#0F766E', fontSize: 13, fontWeight: '800' },
  budgetComparisonRow: { marginTop: 8 },
  budgetExceededText: { color: '#B42318', fontSize: 12, lineHeight: 14, fontWeight: '700', marginTop: 3 },
  budgetRemainingText: { color: '#64748B', fontSize: 12, lineHeight: 14, marginTop: 3 },
  categoryBreakdownRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10, marginBottom: 4 },
  categoryBreakdownName: { flex: 1, flexShrink: 1, color: '#334155', fontSize: 14, lineHeight: 17 },
  categoryBreakdownValue: { maxWidth: '55%', flexShrink: 1, color: '#0F172A', fontSize: 14, lineHeight: 17, fontWeight: '800', textAlign: 'right', fontVariant: ['tabular-nums'] },
  analyticsFieldLabel: { color: '#334155', fontSize: 13, fontWeight: '700', marginBottom: 5 },
  goalResult: { backgroundColor: '#E8F4F1', padding: 14, borderRadius: 12, marginTop: 4, marginBottom: 8 },
  goalResultAmount: { color: '#0F766E', fontSize: 22, fontWeight: '800', marginTop: 4 },
  billRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#E2E8F0' },
  billForm: { marginTop: 10, padding: 12, borderWidth: 1, borderColor: '#D8E2DF', borderRadius: 12, backgroundColor: '#F8FAFC' },
  billDueNotice: { backgroundColor: '#FFF1E8', borderColor: '#F3B999', borderWidth: 1, borderRadius: 10, padding: 11, marginBottom: 8 },
  billDueTitle: { color: '#9A3412', fontSize: 14, fontWeight: '800', marginBottom: 4 },
  billDueText: { color: '#7C2D12', fontSize: 13, lineHeight: 17 },
  datePickButton: { backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, minHeight: 52 },
  datePickLabel: { color: '#64748B', fontSize: 12, fontWeight: '700' },
  datePickValue: { color: '#0F172A', fontSize: 14, fontWeight: '700', marginTop: 3 },
  calendarHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  calendarNavButton: { width: 38, height: 38, borderRadius: 10, backgroundColor: '#E8EFED', alignItems: 'center', justifyContent: 'center' },
  calendarMonth: { color: '#0F172A', fontSize: 14, fontWeight: '800', textTransform: 'capitalize' },
  calendarGrid: { flexDirection: 'row', flexWrap: 'wrap' },
  calendarWeekday: { width: '14.2857%', height: 32, color: '#64748B', fontSize: 12, fontWeight: '700', textAlign: 'center', textAlignVertical: 'center' },
  calendarDay: { width: '14.2857%', height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 10 },
  calendarDayDisabled: { backgroundColor: '#F1F5F9' },
  calendarDaySelected: { backgroundColor: '#0F3D3E' },
  calendarDayText: { color: '#334155', fontSize: 14, fontWeight: '600' },
  calendarDayTextDisabled: { color: '#94A3B8' },
  calendarDayTextSelected: { color: '#FFFFFF', fontWeight: '800' },
  settingsSectionTitle: { color: '#0F3D3E', fontSize: 14, fontWeight: '800', marginBottom: 8 },
  updateSectionTitle: { marginTop: 16, paddingTop: 6 },
  settingsRow: { minHeight: 58, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: '#E2E8F0' },
  settingsRowTitle: { color: '#1F2937', fontSize: 14, fontWeight: '800' },
  settingsRowSub: { color: '#64748B', fontSize: 12, marginTop: 2 },
  updateVersionRow: { minHeight: 46, flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 4 },
  updateCheckButton: { paddingHorizontal: 12, minHeight: 38, justifyContent: 'center' },
  updateCheckStatus: { color: '#64748B', fontSize: 12, lineHeight: 15, marginVertical: 4 },
  updateGuideHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 5 },
  updateGuideTitle: { flex: 1, color: '#0F3D3E', fontSize: 13, fontWeight: '800' },
  updateGuideClose: { color: '#475569', fontSize: 22, lineHeight: 24, paddingHorizontal: 3 },
  updateGuideText: { color: '#334155', fontSize: 12, lineHeight: 15, marginTop: 4 },
  pocketManagerItem: { minHeight: 58, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: '#E2E8F0' },
  pocketManagerActions: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  pocketManagerBalanceButton: { minHeight: 38, justifyContent: 'center', paddingHorizontal: 10, borderRadius: 10, backgroundColor: '#E8F4F1' },
  pocketManagerBalanceText: { color: '#0F3D3E', fontSize: 13, fontWeight: '700' },
  pocketManagerDeleteButton: { width: 38, height: 38, borderRadius: 12, backgroundColor: '#FEF2F2', alignItems: 'center', justifyContent: 'center' },
  pocketColorOptions: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginVertical: 8 },
  pocketColorSwatch: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: '#FFFFFF' },
  pocketColorSwatchSelected: { borderWidth: 3, borderColor: '#A7F3D0' },
  privacyCurtain: { flex: 1, backgroundColor: '#0F3D3E', alignItems: 'center', justifyContent: 'center' },
  privacyCurtainTitle: { color: '#FFFFFF', fontSize: 24, fontWeight: '800' },
  privacyCurtainCopy: { color: '#D5E5E1', fontSize: 14, marginTop: 8 },
  toastText: { color: '#FFFFFF', fontSize: 14, lineHeight: 18, fontWeight: '700', textAlign: 'center', flexShrink: 1 },
  body: {
    flex: 1,
    backgroundColor: '#F4F5F7',
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    padding: 16,
    width: '100%',
    maxWidth: 480,
    alignSelf: 'center',
  },
  heroCard: {
    borderRadius: 20,
    padding: 20,
    marginBottom: 18,
    elevation: 4,
    shadowColor: '#0F3D3E',
    shadowOpacity: 0.18,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
  },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', width: '100%' },
  heroLabel: { color: '#D1FAE5', fontSize: 14, fontWeight: '600' },
  heroToggle: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },
  heroBalance: { color: '#FFFFFF', fontSize: 30, fontWeight: '800', marginVertical: 8, fontVariant: ['tabular-nums'] },
  todaySpendLabel: { color: '#D1FAE5', fontSize: 14, fontWeight: '700', marginBottom: 10 },
  ownerGreeting: { color: '#3F5B54', fontSize: 17, lineHeight: 24, fontWeight: '800', marginBottom: 10, marginLeft: 4 },
  runwayPill: {
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(255,255,255,0.18)',
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 20,
  },
  runwayPillText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  actionGrid: { flexDirection: 'row', gap: 8, marginBottom: 20 },
  actionTile: {
    flex: 1,
    minHeight: 96,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 9,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  actionTileDisabled: { opacity: 0.55 },
  actionCircle: { width: 48, height: 48, borderRadius: 16, justifyContent: 'center', alignItems: 'center', marginBottom: 6 },
  actionIcon: { fontSize: 18, fontWeight: '800' },
  actionLabel: { fontSize: 13, fontWeight: '700', color: '#0F172A', textAlign: 'center' },
  txCategoryRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
  txCategorySelect: {
    flex: 1,
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    backgroundColor: '#F8FAFC',
  },
  txCategoryLocked: { backgroundColor: '#F1F5F9', borderColor: '#D8E2DF' },
  txCategoryMode: { color: '#64748B', fontSize: 12, fontWeight: '600' },
  txCategoryValue: { color: '#0F172A', fontSize: 15, fontWeight: '700' },
  txCustomButton: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    backgroundColor: '#FFFFFF',
  },
  txCustomButtonText: { color: '#0F3D3E', fontSize: 13, fontWeight: '700' },
  txCategoryOptions: {
    marginBottom: 10,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 10,
    backgroundColor: '#FFFFFF',
  },
  txCategoryOptionsHeader: {
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    marginBottom: 2,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  txCategoryOptionsTitle: { color: '#475569', fontSize: 13, fontWeight: '600', letterSpacing: 0.1 },
  categoryTypeTabs: { flexDirection: 'row', gap: 6, padding: 4, borderRadius: 12, backgroundColor: '#E8EFED', borderWidth: 1, borderColor: '#D8E2DF' },
  categoryTypeTab: { flex: 1, minHeight: 42, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8, borderRadius: 9 },
  categoryTypeTabActive: { backgroundColor: '#0F3D3E' },
  categoryTypeTabText: { color: '#475569', fontSize: 14, fontWeight: '700', textAlign: 'center' },
  categoryTypeTabTextActive: { color: '#FFFFFF' },
  txCategoryManageButton: {
    minWidth: 82,
    height: 30,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 9,
    borderWidth: 1,
    borderColor: '#D6E4E0',
    borderRadius: 8,
    backgroundColor: '#F6FAF9',
  },
  txCategoryManageText: { color: '#0F3D3E', fontSize: 13, fontWeight: '600' },
  categoryModalTitle: { color: '#163F3B', fontSize: 18, fontWeight: '700', letterSpacing: 0.1, marginBottom: 4 },
  categoryModalIntro: { color: '#64748B', fontSize: 14, lineHeight: 18, marginBottom: 16 },
  categoryFieldLabel: { color: '#334155', fontSize: 14, fontWeight: '600', marginBottom: 6 },
  categoryAddRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 },
  categoryNameInput: { flex: 1, minHeight: 44, marginBottom: 0, borderRadius: 10 },
  categoryAddButton: {
    minWidth: 100,
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: '#0F3D3E',
  },
  categoryAddButtonText: { color: '#FFFFFF', fontSize: 14, fontWeight: '600' },
  categoryList: { maxHeight: 260 },
  categoryEmptyState: { color: '#64748B', fontSize: 14, lineHeight: 18, paddingVertical: 12 },
  categoryItem: { paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: '#EEF2F1' },
  categoryItemHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  categoryName: { flex: 1, color: '#1F2937', fontSize: 15, fontWeight: '600', lineHeight: 18 },
  categoryDeleteButton: {
    minWidth: 78,
    height: 34,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 9,
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: 9,
    backgroundColor: '#FFF7F6',
  },
  categoryDeleteButtonText: { color: '#B42318', fontSize: 13, fontWeight: '600' },
  categoryEditButton: { minWidth: 34, height: 34, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#CCFBF1', borderRadius: 9, backgroundColor: '#F0FDFA' },
  categoryConfirmCard: {
    marginTop: 10,
    padding: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 10,
    backgroundColor: '#F8FAFC',
  },
  categoryConfirmTitle: { color: '#263A38', fontSize: 14, fontWeight: '600', marginBottom: 3 },
  categoryConfirmCopy: { color: '#64748B', fontSize: 13, lineHeight: 16 },
  categoryConfirmActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 12 },
  categoryConfirmButton: {
    minWidth: 88,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
    borderRadius: 9,
  },
  categoryCancelButton: { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#CBD5E1' },
  categoryCancelButtonText: { color: '#334155', fontSize: 14, fontWeight: '600' },
  categoryDeleteConfirmButton: { backgroundColor: '#B42318' },
  categoryDeleteConfirmText: { color: '#FFFFFF', fontSize: 14, fontWeight: '600' },
  categoryDoneButton: {
    height: 42,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 14,
    borderRadius: 10,
    backgroundColor: '#E8EFED',
  },
  categoryDoneButtonText: { color: '#173B38', fontSize: 14, fontWeight: '600' },
  txCategoryOption: {
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  txCategoryOptionText: { color: '#334155', fontSize: 14, fontWeight: '600' },
  pinModalHeader: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 14 },
  pinModalIcon: {
    width: 42,
    height: 42,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#E6F0EE',
  },
  pinInputRow: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 12,
    backgroundColor: '#F8FAFC',
  },
  pinInput: { flex: 1, paddingHorizontal: 7, paddingVertical: 12, fontSize: 16, fontWeight: '700', color: '#0F172A' },
  pinCounter: { color: '#64748B', fontSize: 13, fontWeight: '700' },
  validationText: { marginTop: 6, color: '#B91C1C', fontSize: 14, fontWeight: '600' },
  biometricOption: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 14,
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#CCFBF1',
    backgroundColor: '#F0FDFA',
  },
  biometricIcon: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#CCFBF1',
  },
  biometricTitle: { color: '#0F172A', fontSize: 14, fontWeight: '800' },
  biometricDescription: { marginTop: 3, color: '#64748B', fontSize: 12, lineHeight: 14 },
  securityHint: {
    marginBottom: 8,
    padding: 9,
    borderRadius: 10,
    backgroundColor: '#F1F5F9',
    color: '#475569',
    fontSize: 14,
  },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
    width: '100%',
  },
  sectionTitle: { fontSize: 15, fontWeight: '800', color: '#0F172A' },
  sectionLink: { fontSize: 14, fontWeight: '700', color: '#0F3D3E' },
  pocketCard: { width: 194, minHeight: 176, borderRadius: 18, padding: 16, marginRight: 10, justifyContent: 'space-between' },
  pocketCardDragging: { borderWidth: 2, borderColor: '#A7F3D0', opacity: 0.9 },
  pocketCardType: { color: 'rgba(255,255,255,0.75)', fontSize: 12, fontWeight: '800' },
  pocketDragHandle: { width: 36, height: 34, borderRadius: 9, backgroundColor: 'rgba(255,255,255,0.18)', alignItems: 'center', justifyContent: 'center' },
  pocketDragHandleActive: { backgroundColor: 'rgba(255,255,255,0.32)' },
  pocketCardName: { color: '#FFFFFF', fontSize: 17, fontWeight: '800', marginTop: 4 },
  pocketCardBalance: { color: '#FFFFFF', fontSize: 16, fontWeight: '800', marginVertical: 8, fontVariant: ['tabular-nums'] },
  pocketCardActions: { flexDirection: 'row', gap: 7 },
  pocketActionButton: { flex: 1, minHeight: 34, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, paddingHorizontal: 5, borderWidth: 1, borderColor: 'rgba(255,255,255,0.28)', backgroundColor: 'rgba(255,255,255,0.17)', borderRadius: 9 },
  pocketCardActionText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 16,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  alertCard: { borderColor: '#B91C1C' },
  cardTitle: { fontSize: 15, fontWeight: '800', color: '#0F172A', marginBottom: 4 },
  bodyText: { fontSize: 15, color: '#334155', marginBottom: 4 },
  mutedText: { fontSize: 14, color: '#64748B', marginBottom: 4 },
  row: { flexDirection: 'row', alignItems: 'center', marginBottom: 8, gap: 6 },
  chip: { backgroundColor: '#F1F5F9', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10 },
  chipActive: { backgroundColor: '#0F3D3E' },
  chipText: { fontSize: 14, fontWeight: '700', color: '#334155' },
  chipTextActive: { color: '#FFFFFF' },
  input: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 12,
    padding: 11,
    fontSize: 15,
    marginBottom: 8,
    color: '#0F172A',
  },
  inputFocused: { borderColor: '#0F766E', backgroundColor: '#FFFFFF' },
  miniLabel: { fontSize: 14, fontWeight: '700', color: '#475569', marginBottom: 4 },
  primaryBtn: { backgroundColor: '#0F3D3E', paddingHorizontal: 14, paddingVertical: 11, borderRadius: 10, alignItems: 'center' },
  primaryBtnText: { color: '#FFFFFF', fontSize: 15, fontWeight: '800' },
  secondaryBtn: { backgroundColor: '#E2E8F0', paddingHorizontal: 12, paddingVertical: 11, borderRadius: 10, alignItems: 'center' },
  secondaryBtnText: { color: '#0F172A', fontSize: 14, fontWeight: '700' },
  runwayGrid: { flexDirection: 'row', gap: 10, marginVertical: 10 },
  runwayBox: { flex: 1, backgroundColor: '#F4F5F7', borderRadius: 12, padding: 12, borderWidth: 1, borderColor: '#E2E8F0' },
  runwayNumber: { fontSize: 20, fontWeight: '800', color: '#0F3D3E', fontVariant: ['tabular-nums'] },
  driftBox: { backgroundColor: '#EFF6F5', padding: 10, borderRadius: 10 },
  driftText: { fontSize: 14, color: '#0F3D3E', fontWeight: '600' },
  barTrack: { height: 8, backgroundColor: '#E2E8F0', borderRadius: 4, overflow: 'hidden' },
  barFill: { height: 8, backgroundColor: '#1A5F5A', borderRadius: 4 },
  txRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' },
  txNote: { fontSize: 15, fontWeight: '700', color: '#0F172A' },
  txSub: { fontSize: 13, color: '#64748B', marginTop: 2 },
  txAmt: { fontSize: 15, fontWeight: '800', fontVariant: ['tabular-nums'] },
  deleteText: { fontSize: 13, color: '#B91C1C', fontWeight: '700', marginTop: 2 },
  privacyFooterBtn: { paddingVertical: 12, alignItems: 'center' },
  privacyFooterText: { fontSize: 14, color: '#64748B', fontWeight: '600', textDecorationLine: 'underline' },
  tabBar: {
    flexDirection: 'row',
    backgroundColor: '#FFFFFF',
    borderRadius: 28,
    paddingVertical: 7,
    paddingHorizontal: 7,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    elevation: 8,
    shadowColor: '#000',
    shadowOpacity: 0.12,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    width: '90%',
    maxWidth: 420,
  },
  analyticsTabBar: { backgroundColor: '#FFFFFF', borderColor: '#E2E8F0' },
  bottomNavWrap: { width: '100%', alignItems: 'center', paddingTop: 8 },
  analyticsBottomNavWrap: { backgroundColor: '#F4F5F7' },
  analyticsTabItem: { backgroundColor: 'transparent' },
  analyticsTabItemActive: { backgroundColor: '#0F3D3E' },
  analyticsTabText: { color: '#64748B' },
  tabItem: { flex: 1, alignItems: 'center', paddingVertical: 10, borderRadius: 22 },
  tabItemActive: { backgroundColor: '#0F3D3E' },
  tabText: { fontSize: 14, fontWeight: '700', color: '#64748B' },
  tabTextActive: { color: '#FFFFFF' },
  sheetBackdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.55)', justifyContent: 'flex-end' },
  sheetCard: { backgroundColor: '#FFFFFF', borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 20, width: '100%', maxWidth: 460, alignSelf: 'center' },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.65)', justifyContent: 'center', padding: 20 },
  modalCard: { backgroundColor: '#FFFFFF', borderRadius: 20, padding: 20, width: '100%', maxWidth: 420, alignSelf: 'center' },
  modalTitle: { fontSize: 17, fontWeight: '800', color: '#0F172A', marginBottom: 8 },
});
