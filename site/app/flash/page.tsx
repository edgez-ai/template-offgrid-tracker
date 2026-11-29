"use client";

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type { CatalogRelease } from '../../lib/flash/catalog';
import { fetchCatalog, flashAccount, firmwareDownloads } from '../../lib/flash/client';
import { DapHid, type HidDevice } from '../../lib/flash/dap-hid';
import { closeFlashConnection, flashEsp, flashNrf, loadArtifacts, parseHostHex, resetEspTransport, type Cortex } from '../../lib/flash/firmware-flash';
import { parseFactoryPage, attachEspFactory, nrfFactorySegment } from '../../lib/flash/factory-data';
import './styles.css';

type Probe = HidDevice & { vendorId: number; productId: number };
type FlashNavigator = Navigator & {
  serial?: { requestPort(): Promise<ConstructorParameters<typeof import('esptool-js').Transport>[0]> };
  hid?: { requestDevice(options: { filters: { vendorId: number; productId: number }[] }): Promise<Probe[]> };
};
type DapRuntime = {
  CmsisDAP: new (transport: DapHid) => { swjClock(hz: number): Promise<void> };
  CortexM: new (proxy: unknown) => Cortex;
};
let dapPromise: Promise<DapRuntime> | undefined;
function dapRuntime(): Promise<DapRuntime> {
  if (!dapPromise) dapPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/vendor/dap.umd.js';
    script.onload = () => {
      const dap = (window as Window & { DAPjs?: DapRuntime }).DAPjs;
      if (dap) resolve(dap); else { dapPromise = undefined; script.remove(); reject(new Error('DAP runtime unavailable.')); }
    };
    script.onerror = () => { dapPromise = undefined; script.remove(); reject(new Error('Could not load the DAP runtime.')); };
    document.head.append(script);
  });
  return dapPromise;
}

export default function FlashPage() {
  const [signedIn, setSignedIn] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [releases, setReleases] = useState<CatalogRelease[]>([]);
  const [selected, setSelected] = useState('');
  const [factoryFile, setFactoryFile] = useState<File | null>(null);
  const factoryInput = useRef<HTMLInputElement | null>(null);
  const [message, setMessage] = useState('Loading private firmware versions…');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [capable, setCapable] = useState({ secure: false, serial: false, hid: false });
  const controller = useRef<AbortController | null>(null);
  const disconnect = useRef<(() => Promise<void>) | undefined>(undefined);
  const release = releases.find(r => r.$id === selected);
  useEffect(() => {
    setCapable({ secure: window.isSecureContext, serial: 'serial' in navigator, hid: 'hid' in navigator });
    const abort = new AbortController();
    void flashAccount.get().then(async () => {
      if (abort.signal.aborted) return [];
      setSignedIn(true); setCheckingSession(false);
      return fetchCatalog(abort.signal);
    }).then(items => {
      setReleases(items);
      setMessage(items.length ? 'Select a firmware version to begin.' : 'No firmware versions have been published yet.');
    }).catch(error => { if (!abort.signal.aborted) { setCheckingSession(false); setMessage(error.code === 401 ? 'Sign in to access firmware.' : error.message); } });
    return () => { abort.abort(); controller.current?.abort(); void disconnect.current?.(); };
  }, []);
  useEffect(() => {
    if (!busy) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);
  async function program() {
    if (!release || busy || !capable.secure) return;
    const abort = new AbortController(); controller.current = abort;
    setBusy(true); setProgress(0); let programming = false;
    try {
      const nav = navigator as FlashNavigator;
      // Device selection must precede network/module awaits to preserve the browser user gesture.
      if (release.target === 'ez-dev01') {
        if (!nav.serial) throw new Error('Use a desktop Chromium browser with Web Serial.');
        const port = await nav.serial.requestPort();
        setMessage('Downloading and verifying private firmware…');
        let loaded = await loadArtifacts(release, await firmwareDownloads(release, abort.signal), abort.signal);
        if (factoryFile) {
          const page = parseFactoryPage(new Uint8Array(await factoryFile.arrayBuffer()), release.target);
          loaded = await attachEspFactory(loaded, page);
        }
        const { ESPLoader, Transport, HardReset, getStubJsonByChipName } = await import('esptool-js');
        setMessage('Loading and verifying ESP32-S3 flasher stub…');
        const stub = await getStubJsonByChipName('ESP32-S3');
        if (!stub?.decodedText?.length || !stub.decodedData?.length) throw new Error('ESP32-S3 stub unavailable.');
        abort.signal.throwIfAborted();
        const transport = new Transport(port); disconnect.current = () => transport.disconnect();
        const loader = new ESPLoader({ transport, baudrate: 921600, romBaudrate: 115200,
          resetConstructors: { hardReset: (serial, usb = false) => {
            const reset = new HardReset(serial, usb); reset.reset = () => resetEspTransport(serial, usb); return reset;
          } }, terminal: { clean() {}, writeLine: setMessage, write: setMessage } });
        programming = true;
        await flashEsp(loader, release, loaded, abort.signal, setProgress, setMessage);
      } else {
        if (!nav.hid) throw new Error('Use a desktop Chromium browser with WebHID.');
        const devices = await nav.hid.requestDevice({ filters: [{ vendorId: 0x1a86, productId: 0x5021 }] });
        if (devices.length !== 1) throw new Error('No supported CH32V203 CMSIS-DAP v1 probe selected.');
        setMessage('Downloading and verifying private host firmware…');
        const loaded = await loadArtifacts(release, await firmwareDownloads(release, abort.signal), abort.signal);
        const factory = factoryFile ? parseFactoryPage(new Uint8Array(await factoryFile.arrayBuffer()), release.target) : null;
        const dap = await dapRuntime(); abort.signal.throwIfAborted();
        const transport = new DapHid(devices[0]); disconnect.current = () => transport.close();
        const proxy = new dap.CmsisDAP(transport); const core = new dap.CortexM(proxy);
        setMessage('Connecting to the CMSIS-DAP probe…');
        await core.connect(); await proxy.swjClock(1000000);
        abort.signal.throwIfAborted();
        const host = loaded.find(a => a.artifact.role === 'host');
        if (!host) throw new Error('Missing host HEX.');
        programming = true; setMessage('Writing and verifying nRF54 host firmware…');
        const segments = parseHostHex(new TextDecoder().decode(host.data));
        if (factory) segments.push(nrfFactorySegment(factory));
        await flashNrf(core, segments, abort.signal, setProgress);
      }
      setMessage('Programming complete. All written bytes verified. Device reset requested.');
    } catch (error) {
      setMessage(abort.signal.aborted ? (programming ? 'Cancelled. Firmware may be incomplete; reconnect and flash the complete version before use.' : 'Cancelled before programming. No firmware was written.') : error instanceof Error ? error.message : String(error));
    } finally {
      if (disconnect.current) {
        setMessage(value => `${value} Closing USB connection…`);
        const closed = await closeFlashConnection(disconnect.current);
        setMessage(value => value.replace(' Closing USB connection…', '') + (closed ? '' : ' USB cleanup timed out. Close this page before reconnecting.'));
      }
      disconnect.current = undefined; setBusy(false);
      setFactoryFile(null); if (factoryInput.current) factoryInput.current.value = '';
    }
  }
  const supported = capable.secure && (release?.target === 'ez-dev01' ? capable.serial : capable.hid);
  if (checkingSession || !signedIn) return <main className="shell"><header className="topbar"><strong>Offgrid Tracker</strong></header><section className="public-flash panel"><h1>Device flash</h1><p role="status">{checkingSession ? 'Checking your session…' : 'Sign in to access the private firmware catalog and flash your device.'}</p>{!checkingSession && <Link href="/">Sign in</Link>}</section></main>;
  return <main className="shell">
    <header className="topbar"><span className="mark">L</span><strong>Offgrid Tracker</strong><nav className="topnav" aria-label="Primary navigation"><Link href="/">Devices</Link><Link className="active" href="/flash/">Web flash</Link></nav></header>
    <section className="public-flash"><p className="eyebrow">PRIVATE FIRMWARE · SIGNED-IN ACCESS</p><h1>Flash your device</h1><p className="lede">Choose a maintained version, connect over USB, and verify every programmed byte.</p>
      <div className="flash-grid"><section className="panel">
        <h2>Firmware catalog</h2>
        <label>Firmware version<select disabled={busy} value={selected} onChange={event => { setSelected(event.target.value); setFactoryFile(null); setProgress(0); }}><option value="">Choose a version</option>{releases.map(r => <option key={r.$id} value={r.$id}>{r.target} / {r.variant} / {r.version}</option>)}</select></label>
        {release && <><p>{release.notes}</p><p className="flash-hint">{release.target === 'ez-dev01' ? 'ESP32-S3 USB serial · 921600 baud · complete factory bundle. The verified IDF ranges and any selected factory page are written.' : 'nRF54L15 host programming · CH32V203 CMSIS-DAP v1 HID probe (1a86:5021) · SWD, GND and target reference voltage. Not a radar update or nRF self-OTA.'}</p></>}
        {release && <><label>Factory data (optional)<input ref={factoryInput} key={release.$id} type="file" accept=".bin" disabled={busy} onChange={event => { const file = event.target.files?.[0] || null; if (file && file.size > 4096) { event.target.value = ''; setFactoryFile(null); setMessage('Factory data must fit one 4096-byte page.'); } else setFactoryFile(file); }} /></label><p className="flash-hint">{factoryFile ? 'Firmware and this per-device factory record will be written and verified before reset.' : 'Select an issued per-device factory binary to program identity and settings in the same operation. Leave empty to preserve existing factory data.'} The file stays in this browser and is never added to the shared firmware catalog.</p></>}
        {!capable.secure && <p className="flash-warning">USB flashing requires HTTPS or localhost.</p>}
        {release && capable.secure && !supported && <p className="flash-warning">Use desktop Chrome or Edge with {release.target === 'ez-dev01' ? 'Web Serial' : 'WebHID'} support.</p>}
        <div className="actions"><button disabled={busy || !release || !supported} onClick={() => void program()}>Select USB device and flash</button>{busy && <button className="secondary" onClick={() => { controller.current?.abort(); setMessage('Cancelling at the next transfer boundary. Keep USB connected.'); }}>Cancel</button>}</div>
        <progress max={100} value={progress} aria-label="Flash progress" /><p role="status" aria-live="polite">{message}</p>
      </section><aside className="panel"><h2>Before you start</h2><p>Use a data-capable USB cable and match the exact hardware variant. Close other serial tools. Keep the device connected until readback and restart finish.</p><p>Your Appwrite session authorizes short-lived downloads from private Storage. No administrator key is sent to this page. Firmware is downloaded only after you select a USB device, then checked before programming begins.</p><p>ESP32 Secure Boot or flash encryption requires the manufacturing programmer. Factory data is changed only when you select a separate validated per-device binary. UICR is never programmed; no recovery or mass erase is performed.</p><p>Versions are maintained in Appwrite Devices → Firmwares.</p></aside></div>
    </section>
  </main>;
}
