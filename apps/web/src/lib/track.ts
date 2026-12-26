'use client';
import { useEffect, useState } from 'react';
import { api, ApiError } from './api';

interface Bridge { postMessage: (s: string) => void }
/** The driver app, when this page runs inside it. It goes on sending the location while the phone is locked. */
export const native = () => (window as { ReactNativeWebView?: Bridge }).ReactNativeWebView;
interface Point { latitude: number; longitude: number; accuracy_m: number; speed_kmh: number | null; recorded_at: string }
export type Tracking = 'off' | 'on' | 'denied' | 'ended';

/** Sends where the driver is while a trip runs, with a key that can do nothing else. A plain browser sends only while this page is open. */
export function useTracking(trip: string | null | undefined, agreed: boolean): Tracking {
  const [state, setState] = useState<Tracking>('off');
  useEffect(() => {
    // Nothing is known yet, for example without a connection: the driver app goes on as it was.
    if (trip === undefined) return;
    const app = native();
    if (!trip || !agreed) { app?.postMessage(JSON.stringify({ type: 'stop' })); setState('off'); return; }
    let gone = false;
    let stop = () => {};
    void (async () => {
      let k: { key: string; interval_seconds: number };
      try { k = await api('POST', `/trips/${trip}/tracking-key`); } catch { if (!gone) setState('off'); return; }
      if (gone) return;
      if (app) {
        // The app answers once the phone's own permission question has been answered.
        const heard = (e: Event) => setState((e as CustomEvent<string>).detail === 'on' ? 'on' : 'denied');
        window.addEventListener('driver-app', heard);
        stop = () => window.removeEventListener('driver-app', heard);
        app.postMessage(JSON.stringify({ type: 'track', key: k.key, interval_seconds: k.interval_seconds, url: `${location.origin}/api/v1/trips/positions` })); return;
      }
      if (!navigator.geolocation) return setState('denied');
      const points: Point[] = [];
      let last = 0;
      const watch = navigator.geolocation.watchPosition((p) => {
        setState('on');
        if (p.timestamp - last < k.interval_seconds * 1000) return;
        last = p.timestamp;
        points.push({ latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy_m: Math.min(p.coords.accuracy, 100_000), speed_kmh: p.coords.speed == null || p.coords.speed < 0 ? null : Math.min(p.coords.speed * 3.6, 400), recorded_at: new Date(p.timestamp).toISOString() });
        void flush();
      }, (e) => { if (e.code === e.PERMISSION_DENIED) setState('denied'); }, { enableHighAccuracy: true, maximumAge: 10_000 });
      let sending = false;
      const flush = async () => {
        if (sending || !points.length) return;
        sending = true;
        const part = points.slice(0, 200);
        try { await api('POST', '/trips/positions', { key: k.key, points: part }); points.splice(0, part.length); }
        catch (e) { if (e instanceof ApiError && e.status === 403) { stop(); setState('ended'); } if (points.length > 2000) points.splice(0, points.length - 2000); }
        finally { sending = false; }
      };
      const timer = setInterval(() => void flush(), 30_000);
      stop = () => { navigator.geolocation.clearWatch(watch); clearInterval(timer); };
    })();
    return () => { gone = true; stop(); };
  }, [trip, agreed]);
  return state;
}
