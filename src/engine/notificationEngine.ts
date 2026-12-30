import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

const DAILY_REMINDER_SOURCE = 'danaloka-daily-reminder';
const BILL_REMINDER_SOURCE = 'danaloka-monthly-bill';
const BUDGET_ALERT_SOURCE = 'danaloka-budget-alert';
const LEGACY_DAILY_REMINDER_TITLE = 'DanaLoka — Rekap Singkat Hari Ini';

export type MonthlyBillReminder = {
  id: string;
  name: string;
  dueDay: number;
};

export type BillReminderSyncResult = 'scheduled' | 'permission-denied' | 'unsupported';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

async function cancelNotificationsForSources(sources: string[], includeLegacyDaily = false): Promise<void> {
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  const matching = scheduled.filter((notification) => {
    const source = notification.content.data?.source;
    return sources.includes(String(source)) ||
      (includeLegacyDaily && notification.content.title === LEGACY_DAILY_REMINDER_TITLE);
  });
  await Promise.all(
    matching.map((notification) =>
      Notifications.cancelScheduledNotificationAsync(notification.identifier)
    )
  );
}

async function requestNotificationPermission(): Promise<boolean> {
  const { status: existing } = await Notifications.getPermissionsAsync();
  const finalStatus = existing === 'granted'
    ? existing
    : (await Notifications.requestPermissionsAsync()).status;
  return finalStatus === 'granted';
}

export async function scheduleDailyReminder(hour: number = 20, minute: number = 30): Promise<boolean> {
  if (Platform.OS === 'web') {
    return true;
  }
  if (!(await requestNotificationPermission())) return false;

  await cancelNotificationsForSources([DAILY_REMINDER_SOURCE], true);
  await Notifications.scheduleNotificationAsync({
    content: {
      title: LEGACY_DAILY_REMINDER_TITLE,
      body: 'Sudah mencatat pemasukan dan pengeluaran hari ini? Luangkan 10 detik untuk memperbarui catatan Anda.',
      data: { source: DAILY_REMINDER_SOURCE },
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DAILY,
      hour,
      minute,
    },
  });
  return true;
}

export async function cancelReminders(): Promise<void> {
  if (Platform.OS === 'web') return;
  await cancelNotificationsForSources([DAILY_REMINDER_SOURCE], true);
}

export async function syncMonthlyBillReminders(
  bills: MonthlyBillReminder[],
  requestPermission = false
): Promise<BillReminderSyncResult> {
  if (Platform.OS === 'web') return 'unsupported';

  await cancelNotificationsForSources([BILL_REMINDER_SOURCE]);
  if (bills.length === 0) return 'scheduled';
  if (requestPermission && !(await requestNotificationPermission())) return 'permission-denied';

  const { status } = await Notifications.getPermissionsAsync();
  if (status !== 'granted') return 'permission-denied';

  for (const bill of bills) {
    await Notifications.scheduleNotificationAsync({
      content: {
        title: 'Tagihan jatuh tempo hari ini',
        body: `${bill.name} jatuh tempo hari ini. Buka DanaLoka untuk melihat nominal dan mencatat pembayaran.`,
        data: { source: BILL_REMINDER_SOURCE, billId: bill.id },
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.MONTHLY,
        day: bill.dueDay,
        hour: 9,
        minute: 0,
      },
    });
  }
  return 'scheduled';
}

export async function sendBudgetExceededNotification(body: string): Promise<boolean> {
  if (Platform.OS === 'web' || !(await requestNotificationPermission())) return false;
  await Notifications.scheduleNotificationAsync({
    content: {
      title: 'Budget terlampaui',
      body,
      data: { source: BUDGET_ALERT_SOURCE },
    },
    trigger: null,
  });
  return true;
}

export async function cancelAllDanaLokaReminders(): Promise<void> {
  if (Platform.OS === 'web') return;
  await cancelNotificationsForSources(
    [DAILY_REMINDER_SOURCE, BILL_REMINDER_SOURCE, BUDGET_ALERT_SOURCE],
    true
  );
}
