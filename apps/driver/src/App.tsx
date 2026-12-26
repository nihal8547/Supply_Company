import AsyncStorage from '@react-native-async-storage/async-storage';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, BackHandler, Keyboard, Linking, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { goes, toOrigin } from './address';
import { start, stop } from './track';

const SERVER = 'server';
/** Set when the app is built for one company's own server; otherwise the driver types it once. */
const FIXED = toOrigin(process.env.EXPO_PUBLIC_SERVER ?? '', __DEV__);

export default function App() {
  const [origin, setOrigin] = useState<string | null | undefined>(FIXED ?? undefined);
  useEffect(() => { if (!FIXED) void AsyncStorage.getItem(SERVER).then((s) => setOrigin(s ? toOrigin(s, __DEV__) : null)); }, []);
  const choose = async (o: string | null) => {
    if (o) await AsyncStorage.setItem(SERVER, o);
    else { await stop(); await AsyncStorage.removeItem(SERVER); }
    setOrigin(o);
  };
  return <SafeAreaProvider>
    <StatusBar style="dark" />
    <SafeAreaView style={s.page}>
      {origin === undefined ? <Wait /> : origin ? <Pages key={origin} origin={origin} onLeave={FIXED ? undefined : () => void choose(null)} /> : <Server onDone={(o) => void choose(o)} />}
    </SafeAreaView>
  </SafeAreaProvider>;
}

const Wait = () => <View style={s.middle}><ActivityIndicator size="large" color={GREEN} /></View>;

function Server({ onDone }: { onDone: (origin: string) => void }) {
  const [typed, setTyped] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    Keyboard.dismiss();
    const o = toOrigin(typed, __DEV__);
    if (!o) return setError('Type the address your office uses, such as erp.company.com');
    setBusy(true); setError('');
    try {
      const r = await fetch(`${o}/manifest.webmanifest`);
      if (!r.ok || !String((await r.json() as { name?: string }).name).includes('Webbea')) throw new Error();
      onDone(o);
    } catch { setError('This address does not answer. Check it with your office, and check your internet.'); setBusy(false); }
  };
  return <View style={s.form}>
    <Text style={s.title}>Webbea Driver</Text>
    <Text style={s.label}>Web address of your office</Text>
    <TextInput style={s.input} value={typed} onChangeText={setTyped} onSubmitEditing={() => void go()} autoCapitalize="none" autoCorrect={false} keyboardType="url" returnKeyType="go" placeholder="erp.company.com" placeholderTextColor="#94a3b8" accessibilityLabel="Web address of your office" />
    {!!error && <Text style={s.error} accessibilityRole="alert">{error}</Text>}
    <Button label={busy ? 'Connecting' : 'Continue'} disabled={busy} onPress={() => void go()} />
  </View>;
}

function Pages({ origin, onLeave }: { origin: string; onLeave?: () => void }) {
  const web = useRef<WebView<object>>(null);
  const back = useRef(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const on = BackHandler.addEventListener('hardwareBackPress', () => { if (!back.current) return false; web.current?.goBack(); return true; });
    return () => on.remove();
  }, []);

  /** The page fetches the document itself, because only the page is signed in, and hands it over. */
  const fetchFile = useCallback((url: string) => web.current?.injectJavaScript(`(async()=>{try{const r=await fetch(${JSON.stringify(url)});if(!r.ok)throw 0;const b=await r.blob();const d=await new Promise((y,n)=>{const f=new FileReader();f.onload=()=>y(f.result);f.onerror=n;f.readAsDataURL(b)});const n=/filename="?([^";]+)/.exec(r.headers.get('content-disposition')||'');window.ReactNativeWebView.postMessage(JSON.stringify({type:'file',name:n?n[1]:'document',mime:b.type,data:String(d).split(',')[1]}))}catch{window.ReactNativeWebView.postMessage('{"type":"file"}')}})();true;`), []);

  const allow = useCallback(({ url, isTopFrame = true }: { url: string; isTopFrame?: boolean }) => {
    const to = goes(url, origin);
    if (to === 'file') fetchFile(url);
    else if (to === 'phone' && isTopFrame) void Linking.openURL(url).catch(() => Alert.alert('No app on this phone opens that link.'));
    return to === 'stay';
  }, [origin, fetchFile]);

  const heard = async ({ nativeEvent: e }: WebViewMessageEvent) => {
    if (toOrigin(e.url, true) !== origin) return;
    let m: { type?: string; key?: string; url?: string; interval_seconds?: number; name?: string; mime?: string; data?: string };
    try { m = JSON.parse(e.data); } catch { return; }
    if (m.type === 'stop') await stop();
    else if (m.type === 'track' && typeof m.key === 'string') {
      const state = await start({ key: m.key, url: `${origin}/api/v1/trips/positions`, interval_seconds: Math.max(10, Number(m.interval_seconds) || 60) }).catch(() => 'denied');
      web.current?.injectJavaScript(`window.dispatchEvent(new CustomEvent('driver-app',{detail:'${state}'}));true;`);
    } else if (m.type === 'file') {
      if (!m.data) return Alert.alert('The document could not be opened.', 'Check your internet and try again.');
      const ending = m.mime === 'application/pdf' ? '.pdf' : m.mime === 'image/png' ? '.png' : m.mime === 'image/webp' ? '.webp' : '.jpg';
      const file = new File(Paths.cache, `${(m.name ?? 'document').replace(/\.\w{2,4}$/, '').replace(/[^\w.-]+/g, '-').slice(0, 80)}${ending}`);
      try {
        file.create({ overwrite: true });
        file.write(m.data, { encoding: 'base64' });
        await Sharing.shareAsync(file.uri, { mimeType: m.mime });
      } catch { Alert.alert('The document could not be opened.'); }
    }
  };

  if (failed) return <View style={s.form}>
    <Text style={s.title}>No connection</Text>
    <Text style={s.text}>The office cannot be reached. Your location goes on being saved on this phone and is sent later.</Text>
    <Button label="Try again" onPress={() => setFailed(false)} />
    {onLeave && <Pressable accessibilityRole="button" onPress={() => Alert.alert('Use another address?', 'You have to sign in again.', [{ text: 'Cancel', style: 'cancel' }, { text: 'Change', onPress: onLeave }])}><Text style={s.link}>Use another web address</Text></Pressable>}
  </View>;

  return <WebView<object>
    ref={web}
    source={{ uri: `${origin}/trips/mine` }}
    originWhitelist={['*']}
    onShouldStartLoadWithRequest={allow}
    onNavigationStateChange={(n) => { back.current = n.canGoBack; }}
    onMessage={(e) => void heard(e)}
    onError={() => setFailed(true)}
    renderError={() => <Wait />}
    onContentProcessDidTerminate={() => web.current?.reload()}
    onRenderProcessGone={() => web.current?.reload()}
    startInLoadingState
    renderLoading={() => <View style={StyleSheet.absoluteFill}><Wait /></View>}
    setSupportMultipleWindows={false}
    allowsBackForwardNavigationGestures
    allowsInlineMediaPlayback
    mediaCapturePermissionGrantType="grantIfSameHostElsePrompt"
    mixedContentMode="never"
    allowFileAccess={false}
    webviewDebuggingEnabled={__DEV__}
  />;
}

const Button = ({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) =>
  <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={({ pressed }) => [s.button, (pressed || disabled) && { opacity: 0.7 }]}><Text style={s.buttonText}>{label}</Text></Pressable>;

const GREEN = '#0f766e';
const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#fff' },
  middle: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#fff' },
  form: { flex: 1, justifyContent: 'center', padding: 24, gap: 12 },
  title: { fontSize: 24, fontWeight: '600', color: '#0f172a', marginBottom: 8 },
  text: { fontSize: 16, lineHeight: 23, color: '#475569' },
  label: { fontSize: 15, color: '#334155' },
  input: { height: 50, borderWidth: 1, borderColor: '#cbd5e1', borderRadius: 8, paddingHorizontal: 14, fontSize: 17, color: '#0f172a' },
  error: { fontSize: 15, lineHeight: 21, color: '#b91c1c' },
  button: { height: 50, borderRadius: 8, backgroundColor: GREEN, alignItems: 'center', justifyContent: 'center', marginTop: 8 },
  buttonText: { color: '#fff', fontSize: 17, fontWeight: '600' },
  link: { color: GREEN, fontSize: 16, paddingVertical: 12, textAlign: 'center' },
});
