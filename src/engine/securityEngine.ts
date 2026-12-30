import AsyncStorage from '@react-native-async-storage/async-storage';

const KEY_PIN = '@danaloka_pin_v1';
const KEY_BIO = '@danaloka_bio_v1';
const KEY_AUTOLOCK = '@danaloka_autolock_v1';

// Hash sederhana deterministik untuk lokal (lebih baik ganti ke expo-crypto SHA-256)
export function simplePinHash(pin: string): string {
  let h = 2166136261;
  for (let i = 0; i < pin.length; i++) {
    h ^= pin.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

export async function loadSecurityState() {
  const [pinHash, bio, autoLock] = await Promise.all([
    AsyncStorage.getItem(KEY_PIN),
    AsyncStorage.getItem(KEY_BIO),
    AsyncStorage.getItem(KEY_AUTOLOCK),
  ]);
  return {
    hasPin: Boolean(pinHash),
    pinHash: pinHash ?? '',
    biometricEnabled: bio === 'true',
    autoLockSeconds: (Number(autoLock) || 60) as 0 | 30 | 60 | 300,
  };
}

export async function savePin(pin: string) {
  await AsyncStorage.setItem(KEY_PIN, simplePinHash(pin.trim()));
}

export async function clearPin() {
  await AsyncStorage.multiRemove([KEY_PIN, KEY_BIO]);
}

export async function verifyPin(pin: string, storedHash: string) {
  return simplePinHash(pin.trim()) === storedHash;
}
