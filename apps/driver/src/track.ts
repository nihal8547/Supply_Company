import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Battery from 'expo-battery';
import * as Location from 'expo-location';
import * as SecureStore from 'expo-secure-store';
import * as TaskManager from 'expo-task-manager';
import { PermissionsAndroid, Platform } from 'react-native';

const TASK = 'trip-location';
const TRIP = 'trip';
const POINTS = 'points';
/** The trip the stored points belong to. */
const OF = 'points-of';
/** A day without a connection at one point a minute still fits. */
const MOST = 2000;
/** The phone is locked for most of a trip, and the key has to be readable then too. */
const LOCKED = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

export interface Trip { key: string; url: string; interval_seconds: number }
interface Point { latitude: number; longitude: number; accuracy_m: number | null; speed_kmh: number | null; battery_percent: number | null; recorded_at: string }

/** One change to the stored points at a time, so that a new point is never lost while others are being sent. */
let turn: Promise<unknown> = Promise.resolve();
const inTurn = <T>(f: () => Promise<T>): Promise<T> => {
  const mine = turn.then(f, f);
  turn = mine.catch(() => undefined);
  return mine;
};

const trip = async (): Promise<Trip | null> => {
  const s = await SecureStore.getItemAsync(TRIP, LOCKED);
  return s ? (JSON.parse(s) as Trip) : null;
};
const waiting = async (): Promise<Point[]> => JSON.parse((await AsyncStorage.getItem(POINTS)) ?? '[]') as Point[];

export const toPoint = (l: Location.LocationObject, battery: number): Point => ({
  latitude: l.coords.latitude,
  longitude: l.coords.longitude,
  accuracy_m: l.coords.accuracy == null || l.coords.accuracy < 0 ? null : Math.min(l.coords.accuracy, 100_000),
  speed_kmh: l.coords.speed == null || l.coords.speed < 0 ? null : Math.min(l.coords.speed * 3.6, 400),
  battery_percent: battery < 0 ? null : Math.round(battery * 100),
  recorded_at: new Date(l.timestamp).toISOString(),
});

async function send(t: Trip): Promise<void> {
  let points = await waiting();
  while (points.length) {
    const part = points.slice(0, 200);
    let status: number;
    try {
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(), 20_000);
      try {
        status = (await fetch(t.url, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'omit', body: JSON.stringify({ key: t.key, points: part }), signal: stop.signal })).status;
      } finally { clearTimeout(timer); }
    } catch { return; }
    // The trip has ended, the consent was taken back, or the page has just asked for a new key. In the last case the points are still wanted.
    if (status === 403) return halt();
    // 400: the server will never accept these, so they must not hold back the ones after them.
    if (status !== 200 && status !== 400) return;
    points = points.slice(part.length);
    await AsyncStorage.setItem(POINTS, JSON.stringify(points));
  }
}

async function halt(): Promise<void> {
  if (await Location.hasStartedLocationUpdatesAsync(TASK).catch(() => false)) await Location.stopLocationUpdatesAsync(TASK);
  await SecureStore.deleteItemAsync(TRIP, LOCKED);
}
async function end(): Promise<void> {
  await halt();
  await AsyncStorage.multiRemove([POINTS, OF]);
}

TaskManager.defineTask<{ locations: Location.LocationObject[] }>(TASK, ({ data, error }) => inTurn(async () => {
  if (error) return;
  const t = await trip();
  if (!t) return end();
  const battery = await Battery.getBatteryLevelAsync().catch(() => -1);
  const points = await waiting();
  for (const l of [...data.locations].sort((a, b) => a.timestamp - b.timestamp)) {
    const last = points.at(-1);
    // iPhones ignore the interval and report every few metres.
    if (!last || l.timestamp - Date.parse(last.recorded_at) >= t.interval_seconds * 900) points.push(toPoint(l, battery));
  }
  await AsyncStorage.setItem(POINTS, JSON.stringify(points.slice(-MOST)));
  await send(t);
}));

/** Starts following the driver. Only "while using the app" is asked for: Android shows a notification for as long as it runs, iPhones a blue mark. */
export const start = (t: Trip): Promise<'on' | 'denied'> => inTurn(async () => {
  if (!(await Location.requestForegroundPermissionsAsync()).granted) return 'denied';
  // Without it the location still works, only Android's notification about it stays hidden.
  if (Platform.OS === 'android' && Number(Platform.Version) >= 33) await PermissionsAndroid.request('android.permission.POST_NOTIFICATIONS').catch(() => undefined);
  const id = t.key.split('.')[1] ?? '';
  if ((await AsyncStorage.getItem(OF)) !== id) await AsyncStorage.removeItem(POINTS);
  await AsyncStorage.setItem(OF, id);
  await SecureStore.setItemAsync(TRIP, JSON.stringify(t), LOCKED);
  await Location.startLocationUpdatesAsync(TASK, {
    accuracy: Location.Accuracy.High,
    timeInterval: t.interval_seconds * 1000,
    distanceInterval: 0,
    activityType: Location.ActivityType.AutomotiveNavigation,
    pausesUpdatesAutomatically: false,
    showsBackgroundLocationIndicator: true,
    foregroundService: { notificationTitle: 'Trip is running', notificationBody: 'Your office sees where you are until the trip ends.', notificationColor: '#0f766e', killServiceOnDestroy: false },
  });
  await send(t);
  return 'on';
});

export const stop = (): Promise<void> => inTurn(end);
