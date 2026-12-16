"use client";

import Login from "./Login";
import QRCode from "qrcode";
import { enroll } from "../../lib/flash/client";
import { useEffect, useRef, useState } from "react";
import type { CatalogRelease } from "../../lib/flash/catalog";
import {
  fetchCatalog,
  flashAccount,
  firmwareDownloads,
} from "../../lib/flash/client";
import { DapHid, type HidDevice } from "../../lib/flash/dap-hid";
import {
  closeFlashConnection,
  flashEsp,
  flashNrf,
  loadArtifacts,
  parseHostHex,
  resetEspTransport,
  type Cortex,
} from "../../lib/flash/firmware-flash";
import {
  parseFactoryPage,
  attachEspFactory,
  nrfFactorySegment,
} from "../../lib/flash/factory-data";
import {
  defaultFactorySettings,
  validateFactorySettings,
  generateFactory,
  supportsLocalFactory,
  type GeneratedFactory,
} from "../../lib/flash/factory-generator";
import FactorySettingsForm from "./FactorySettings";
import "./styles.css";

type Probe = HidDevice & { vendorId: number; productId: number };
type FlashNavigator = Navigator & {
  serial?: {
    requestPort(): Promise<
      ConstructorParameters<typeof import("esptool-js").Transport>[0]
    >;
  };
  hid?: {
    requestDevice(options: {
      filters: { vendorId: number; productId: number }[];
    }): Promise<Probe[]>;
  };
};
type DapRuntime = {
  CmsisDAP: new (transport: DapHid) => { swjClock(hz: number): Promise<void> };
  CortexM: new (proxy: unknown) => Cortex;
};
let dapPromise: Promise<DapRuntime> | undefined;
function dapRuntime(): Promise<DapRuntime> {
  if (!dapPromise)
    dapPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "/vendor/dap.umd.js";
      script.onload = () => {
        const dap = (window as Window & { DAPjs?: DapRuntime }).DAPjs;
        if (dap) resolve(dap);
        else {
          dapPromise = undefined;
          script.remove();
          reject(new Error("DAP runtime unavailable."));
        }
      };
      script.onerror = () => {
        dapPromise = undefined;
        script.remove();
        reject(new Error("Could not load the DAP runtime."));
      };
      document.head.append(script);
    });
  return dapPromise;
}

export default function FlashPage() {
  const [signedIn, setSignedIn] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [releases, setReleases] = useState<CatalogRelease[]>([]);
  const [selected, setSelected] = useState("");
  const [factoryFile, setFactoryFile] = useState<File | null>(null);
  const factoryInput = useRef<HTMLInputElement | null>(null);
  const [factoryMode, setFactoryMode] = useState<
    "preserve" | "generate" | "file"
  >("generate");
  const [factorySettings, setFactorySettings] = useState({
    ...defaultFactorySettings,
  });
  const [generatedBackup, setGeneratedBackup] =
    useState<GeneratedFactory | null>(null);
  const [backupLinks, setBackupLinks] = useState({ binary: "", pairing: "" });
  const [message, setMessage] = useState("Loading private firmware versions…");
  const [qr,setQR]=useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [capable, setCapable] = useState({
    secure: false,
    serial: false,
    hid: false,
  });
  const controller = useRef<AbortController | null>(null);
  const disconnect = useRef<(() => Promise<void>) | undefined>(undefined);
  const release = releases.find((r) => r.$id === selected);
  useEffect(() => {
    setCapable({
      secure: window.isSecureContext,
      serial: "serial" in navigator,
      hid: "hid" in navigator,
    });
    const abort = new AbortController();
    void flashAccount
      .get()
      .then(async () => {
        if (abort.signal.aborted) return [];
        setSignedIn(true);
        setCheckingSession(false);
        return fetchCatalog(abort.signal);
      })
      .then((items) => {
        setReleases(items);
        setMessage(
          items.length
            ? "Select a firmware version to begin."
            : "No firmware versions have been published yet.",
        );
      })
      .catch((error) => {
        if (!abort.signal.aborted) {
          setCheckingSession(false);
          setMessage(
            error.code === 401 ? "Sign in to access firmware." : error.message,
          );
        }
      });
    return () => {
      abort.abort();
      controller.current?.abort();
      void disconnect.current?.();
    };
  }, []);
  useEffect(() => {
    if (!generatedBackup) {
      setBackupLinks({ binary: "", pairing: "" });
      return;
    }
    const binary = URL.createObjectURL(
      new Blob([generatedBackup.page.data.buffer as ArrayBuffer], {
        type: "application/octet-stream",
      }),
    );
    const pairing = URL.createObjectURL(
      new Blob([JSON.stringify(generatedBackup.pairing, null, 2)], {
        type: "application/json",
      }),
    );
    setBackupLinks({ binary, pairing });
    return () => {
      URL.revokeObjectURL(binary);
      URL.revokeObjectURL(pairing);
    };
  }, [generatedBackup]);
  const factoryError =
    release && factoryMode === "generate"
      ? validateFactorySettings(factorySettings, release)
      : "";
  useEffect(() => {
    if (!busy) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);
  async function program() {
    if (
      !release ||
      busy ||
      !capable.secure ||
      factoryError ||
      (factoryMode === "file" && !factoryFile)
    )
      return;
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    setProgress(0);
    setGeneratedBackup(null);
    let programming = false;
    let serial = "";
    setQR("");
    try {
      const nav = navigator as FlashNavigator;
      // Device selection must precede network/module awaits to preserve the browser user gesture.
      if (release.target === "ez-dev01") {
        if (!nav.serial)
          throw new Error("Use a desktop Chromium browser with Web Serial.");
        const port = await nav.serial.requestPort();
        setMessage("Downloading and verifying private firmware…");
        let loaded = await loadArtifacts(
          release,
          await firmwareDownloads(release, abort.signal),
          abort.signal,
        );
        if (factoryMode === "file" && factoryFile) {
          const page = parseFactoryPage(
            new Uint8Array(await factoryFile.arrayBuffer()),
            release.target,
            supportsLocalFactory(release),
          );
          loaded = await attachEspFactory(loaded, page);
        }
        const { ESPLoader, Transport, HardReset, getStubJsonByChipName } =
          await import("esptool-js");
        setMessage("Loading and verifying ESP32-S3 flasher stub…");
        const stub = await getStubJsonByChipName("ESP32-S3");
        if (!stub?.decodedText?.length || !stub.decodedData?.length)
          throw new Error("ESP32-S3 stub unavailable.");
        abort.signal.throwIfAborted();
        const transport = new Transport(port);
        disconnect.current = () => transport.disconnect();
        const loader = new ESPLoader({
          transport,
          baudrate: 921600,
          romBaudrate: 115200,
          resetConstructors: {
            hardReset: (serial, usb = false) => {
              const reset = new HardReset(serial, usb);
              reset.reset = () => resetEspTransport(serial, usb);
              return reset;
            },
          },
          terminal: { clean() {}, writeLine: setMessage, write: setMessage },
        });
        programming = true;
        await flashEsp(
          loader,
          release,
          loaded,
          abort.signal,
          setProgress,
          setMessage,
          factoryMode === "generate"
            ? async (mac) => {
                setMessage("Generating per-device factory data…");
                const generated = await generateFactory(
                  factorySettings,
                  release,
                  mac,
                );
                abort.signal.throwIfAborted();
                serial = generated.serial; setGeneratedBackup(generated);
                return generated.page;
              }
            : undefined,
        );
      } else {
        if (!nav.hid)
          throw new Error("Use a desktop Chromium browser with WebHID.");
        const devices = await nav.hid.requestDevice({
          filters: [{ vendorId: 0x1a86, productId: 0x5021 }],
        });
        if (devices.length !== 1)
          throw new Error("No supported CH32V203 CMSIS-DAP v1 probe selected.");
        setMessage("Downloading and verifying private host firmware…");
        const loaded = await loadArtifacts(
          release,
          await firmwareDownloads(release, abort.signal),
          abort.signal,
        );
        let factory =
          factoryMode === "file" && factoryFile
            ? parseFactoryPage(
                new Uint8Array(await factoryFile.arrayBuffer()),
                release.target,
              )
            : null;
        const dap = await dapRuntime();
        abort.signal.throwIfAborted();
        const transport = new DapHid(devices[0]);
        disconnect.current = () => transport.close();
        const proxy = new dap.CmsisDAP(transport);
        const core = new dap.CortexM(proxy);
        setMessage("Connecting to the CMSIS-DAP probe…");
        await core.connect();
        await proxy.swjClock(1000000);
        if (factoryMode === "generate") {
          if ((await core.readMem32(0x00ffc31c)) !== 0x54b15)
            throw new Error("Connected target is not nRF54L15.");
          const low = await core.readMem32(0x00ffc3a4),
            high = await core.readMem32(0x00ffc3a8);
          if (
            (low === 0 && (high & 65535) === 0) ||
            (low === 0xffffffff && (high & 65535) === 65535)
          )
            throw new Error("Invalid target hardware identity.");
          const mac = [
            ((high >>> 8) & 255) | 192,
            high & 255,
            (low >>> 24) & 255,
            (low >>> 16) & 255,
            (low >>> 8) & 255,
            low & 255,
          ]
            .map((b) => b.toString(16).padStart(2, "0"))
            .join(":");
          const generated = await generateFactory(
            factorySettings,
            release,
            mac,
          );
          abort.signal.throwIfAborted();
          serial = generated.serial; setGeneratedBackup(generated);
          factory = generated.page;
        }
        abort.signal.throwIfAborted();
        const host = loaded.find((a) => a.artifact.role === "host");
        if (!host) throw new Error("Missing host HEX.");
        programming = true;
        setMessage("Writing and verifying nRF54 host firmware…");
        const segments = parseHostHex(new TextDecoder().decode(host.data));
        if (factory) segments.push(nrfFactorySegment(factory));
        await flashNrf(core, segments, abort.signal, setProgress);
      }
      if (serial) {
        setMessage("USB verified. Creating unbound device…");
        try {
          const code = await enroll(serial,release.$id,abort.signal);
          setQR(await QRCode.toDataURL(code,{width:256,margin:4}));
          setMessage("USB verified. Unbound device created. Network registration has not been checked.");
        } catch (error) {
          setMessage("USB verified. Claim QR unavailable. Check the project before retrying. " + (error instanceof Error ? error.message : ""));
        }
      } else setMessage("USB verified. Maintenance only. No device created.");
    } catch (error) {
      setMessage(
        abort.signal.aborted
          ? programming
            ? "Cancelled. Firmware may be incomplete; reconnect and flash the complete version before use."
            : "Cancelled before programming. No firmware was written."
          : error instanceof Error
            ? error.message
            : String(error),
      );
    } finally {
      if (disconnect.current) {
        setMessage((value) => `${value} Closing USB connection…`);
        const closed = await closeFlashConnection(disconnect.current);
        setMessage(
          (value) =>
            value.replace(" Closing USB connection…", "") +
            (closed
              ? ""
              : " USB cleanup timed out. Close this page before reconnecting."),
        );
      }
      disconnect.current = undefined;
      setBusy(false);
      setFactoryFile(null);
      if (factoryInput.current) factoryInput.current.value = "";
    }
  }
  const supported =
    capable.secure &&
    (release?.target === "ez-dev01" ? capable.serial : capable.hid);
  if (checkingSession || !signedIn)
    return (
      <main className="shell">
        <header className="topbar">
          <strong>Offgrid Tracker</strong>
        </header>
        <section className="public-flash panel">
          <h1>Device flash</h1>
          <p role="status">
            {checkingSession
              ? "Checking your session…"
              : "Sign in to access the private firmware catalog and flash your device."}
          </p>
          {!checkingSession && <Login/>}
        </section>
      </main>
    );
  return (
    <main className="shell">
      <header className="topbar">
        <span className="mark">L</span>
        <strong>Offgrid Tracker</strong>
        <button disabled={busy} onClick={async()=>{await flashAccount.deleteSession({sessionId:"current"});window.location.reload();}}>Sign out</button>
      </header>
      <section className="public-flash">
        <p className="eyebrow">TRACKER · FLASH STATION</p>
        <h1>Flash a device</h1>
        <p className="lede">
          Choose a maintained version, connect over USB, and verify every
          programmed byte.
        </p>
        <div className="flash-grid">
          <section className="panel">
            <h2>Firmware catalog</h2>
            <label>
              Firmware version
              <select
                disabled={busy}
                value={selected}
                onChange={(event) => {
                  setSelected(event.target.value);
                  setFactoryFile(null);
                  setProgress(0);
                }}
              >
                <option value="">Choose a version</option>
                {releases.map((r) => (
                  <option key={r.$id} value={r.$id}>
                    {r.target} / {r.variant} / {r.version}
                  </option>
                ))}
              </select>
            </label>
            {release && (
              <>
                <p>{release.notes}</p>
                <p className="flash-hint">
                  {release.target === "ez-dev01"
                    ? "ESP32-S3 USB serial · 921600 baud · complete factory bundle. The verified IDF ranges and any selected factory page are written."
                    : "nRF54L15 host programming · CH32V203 CMSIS-DAP v1 HID probe (1a86:5021) · SWD, GND and target reference voltage. Not a radar update or nRF self-OTA."}
                </p>
              </>
            )}
            {release && (
              <>
                <label>
                  Factory data
                  <select
                    disabled={busy}
                    value={factoryMode}
                    onChange={(event) =>
                      setFactoryMode(event.target.value as typeof factoryMode)
                    }
                  >
                    <option value="generate">New device · generate and enroll</option>
                    <option value="file">Maintenance · existing factory binary</option>
                    <option value="preserve">
                      Maintenance · preserve existing factory data
                    </option>
                  </select>
                </label>
                {factoryMode === "generate" && (
                  <FactorySettingsForm
                    value={factorySettings}
                    onChange={setFactorySettings}
                    target={release.target}
                    disabled={busy}
                  />
                )}
                {factoryMode === "file" && (
                  <>
                    <label>
                      Per-device factory binary
                      <input
                        ref={factoryInput}
                        key={release.$id}
                        type="file"
                        accept=".bin"
                        disabled={busy}
                        onChange={(event) => {
                          const file = event.target.files?.[0] || null;
                          if (file && file.size > 4096) {
                            event.target.value = "";
                            setFactoryFile(null);
                            setMessage(
                              "Factory data must fit one 4096-byte page.",
                            );
                          } else setFactoryFile(file);
                        }}
                      />
                    </label>
                    <p className="flash-hint">
                      The selected per-device record is written and verified
                      with firmware before reset. It is never uploaded into
                      shared firmware versions.
                    </p>
                  </>
                )}
                {factoryError && (
                  <p className="flash-warning">{factoryError}</p>
                )}
              </>
            )}
            {!capable.secure && (
              <p className="flash-warning">
                USB flashing requires HTTPS or localhost.
              </p>
            )}
            {release && capable.secure && !supported && (
              <p className="flash-warning">
                Use desktop Chrome or Edge with{" "}
                {release.target === "ez-dev01" ? "Web Serial" : "WebHID"}{" "}
                support.
              </p>
            )}
            <div className="actions">
              <button
                disabled={
                  busy ||
                  !!qr ||
                  !release ||
                  !supported ||
                  Boolean(factoryError) ||
                  (factoryMode === "file" && !factoryFile)
                }
                onClick={() => void program()}
              >
                Select USB device and flash
              </button>
              {busy && (
                <button
                  className="secondary"
                  onClick={() => {
                    controller.current?.abort();
                    setMessage(
                      "Cancelling at the next transfer boundary. Keep USB connected.",
                    );
                  }}
                >
                  Cancel
                </button>
              )}
            </div>
            {qr && <section className="panel" aria-label="Device claim">
              <h2>Unbound · {generatedBackup?.serial}</h2>
              <img src={qr} alt="Reusable device label" width="256" height="256"/>
              <p>Attach this label to the device. In ChatGPT, upload the QR to EdgeZ Tracker and confirm the serial. Reusable after the current owner releases the device. Save before closing.</p>
              <a href={qr} download="tracker-claim.png">Save claim QR</a>
              <button onClick={()=>{setQR("");setGeneratedBackup(null);setFactorySettings({...defaultFactorySettings});setMessage("Ready for the next device.");}}>Clear and continue</button>
            </section>}
            {generatedBackup && backupLinks.binary && (
              <section className="factory-backup">
                <strong>Factory identity: {generatedBackup.serial}</strong>
                <p>
                  Keep a private backup before starting another device. These
                  files contain private identity or pairing material.
                </p>
                <div className="actions">
                  <a
                    href={backupLinks.binary}
                    download={`factory-${generatedBackup.serial}.bin`}
                  >
                    Download factory backup
                  </a>
                  <a
                    href={backupLinks.pairing}
                    download={`pairing-${generatedBackup.serial}.json`}
                  >
                    Download pairing data
                  </a>
                </div>
                <details>
                  <summary>Show pairing code</summary>
                  <code>
                    {"pin" in generatedBackup.pairing
                      ? String(generatedBackup.pairing.pin)
                      : "pop" in generatedBackup.pairing
                        ? String(generatedBackup.pairing.pop)
                        : ""}
                  </code>
                </details>
              </section>
            )}
            <progress max={100} value={progress} aria-label="Flash progress" />
            <p role="status" aria-live="polite">
              {message}
            </p>
          </section>
          <aside className="panel">
            <h2>Before you start</h2>
            <p>
              Use a data-capable USB cable and match the exact hardware variant.
              Close other serial tools. Keep the device connected until readback
              and restart finish.
            </p>
            <p>
              Your Appwrite session authorizes short-lived downloads from
              private Storage. No administrator key is sent to this page.
              Firmware is downloaded only after you select a USB device, then
              checked before programming begins.
            </p>
            <p>
              ESP32 Secure Boot or flash encryption requires the manufacturing
              programmer. Factory data is replaced only in Generate or Import
              mode. Firmware and factory data are verified before reset. UICR is
              never programmed; no recovery or mass erase is performed.
            </p>
            <p>Versions are maintained in Appwrite Devices → Firmwares.</p>
          </aside>
        </div>
      </section>
    </main>
  );
}
