'use client';
import { Camera, ScanBarcode } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button, Dialog, ErrorNote, Input } from './ui';

/** One field for both kinds of scanning: a USB or Bluetooth scanner types the code and presses Enter; phones use the camera. */
export function ScanInput({ onScan, label = 'Scan a barcode', autoFocus }: { onScan: (code: string) => void; label?: string; autoFocus?: boolean }) {
  const [v, set] = useState('');
  const [camera, setCamera] = useState(false);
  return (
    <div className="flex gap-2">
      <div className="relative flex-1"><ScanBarcode size={17} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-muted" />
        <Input aria-label={label} placeholder={label} autoFocus={autoFocus} autoComplete="off" className="w-full ps-9" value={v} onChange={(e) => set(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (v.trim()) { onScan(v.trim()); set(''); } } }} />
      </div>
      <Button aria-label="Scan with the camera" title="Scan with the camera" onClick={() => setCamera(true)}><Camera size={17} /></Button>
      {camera && <CameraScan onClose={() => setCamera(false)} onScan={(c) => { setCamera(false); onScan(c); }} />}
    </div>
  );
}
function CameraScan({ onScan, onClose }: { onScan: (code: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const done = useRef(onScan);
  const [error, setError] = useState('');
  useEffect(() => { done.current = onScan; });
  useEffect(() => {
    let stopped = false;
    let stop = () => {};
    void (async () => {
      try {
        const { BrowserMultiFormatReader } = await import('@zxing/browser');
        if (stopped) return;
        const controls = await new BrowserMultiFormatReader().decodeFromConstraints({ video: { facingMode: 'environment' } }, video.current!, (r) => { if (r && !stopped) { stopped = true; stop(); done.current(r.getText()); } });
        stop = () => controls.stop();
        if (stopped) stop();
      } catch { setError('The camera could not be opened. Allow camera access for this site, or type the barcode.'); }
    })();
    return () => { stopped = true; stop(); };
  }, []);
  return <Dialog title="Scan a barcode" onClose={onClose}>{error ? <ErrorNote error={error} /> : <><video ref={video} muted playsInline className="aspect-[4/3] w-full rounded-md bg-black object-cover" /><p className="mt-3 text-muted">Hold the barcode in front of the camera.</p></>}</Dialog>;
}
