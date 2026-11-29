import type { FirmwareRelease } from "./firmwares";
import { parseFactoryPage, crc32, type FactoryPage } from "./factory-data";
import { channelsForCountry } from "./halow-channels";
export const deviceModels = [
  { hardware: "base", label: "Base sensor", code: "EZ-DEV54" },
  { hardware: "camera", label: "Camera", code: "EZ-DEV54-CAM" },
  { hardware: "radar", label: "External IWRL6432 radar", code: "EZ-DEV54" },
  { hardware: "gps", label: "GPS", code: "EZ-DEV54-GPS" },
] as const;
export type FactorySettings = {
  serial: string;
  country: string;
  channel: number;
  ssid: string;
  password: string;
  pin: string;
  prefix: string;
  company: string;
  mode: number;
  hardware: "base" | "camera" | "radar" | "gps";
  model: string;
};
export const defaultFactorySettings: FactorySettings = {
  serial: "",
  country: "",
  channel: 0,
  ssid: "",
  password: "",
  pin: "",
  prefix: "EZ",
  company: "",
  mode: 1,
  hardware: "base",
  model: "EZ-DEV54",
};
export type GeneratedFactory = {
  page: FactoryPage;
  pairing: object;
  serial: string;
};
const countries: Record<string, number> = {
  US: 1,
  CA: 2,
  JP: 3,
  AU: 4,
  NZ: 5,
  EU: 6,
};
const encode = new TextEncoder();
export function supportsLocalFactory(release: FirmwareRelease) {
  // This exact producer snapshot accepts unsigned FactoryData; do not extend that assumption to other images.
  return (
    release.target === "ez-dev54" ||
    (release.target === "ez-dev01" &&
      release.variant === "esp32s3-mm6108-8mb" &&
      release.version === "test-476dcdb-8mb" &&
      release.manifest.artifacts.some(
        (a) =>
          a.role === "application-ota" &&
          a.sha256 ===
            "b3a635cbbe81836d2a2d4a71a39430ed077b2bb10e467bbee40e43079e71b703",
      ))
  );
}
export function validateFactorySettings(
  settings: FactorySettings,
  release: FirmwareRelease,
): string {
  if (!supportsLocalFactory(release))
    return "This firmware version needs an issued factory binary; local generation is not enabled for it.";
  if (
    !channelsForCountry(settings.country).length ||
    (release.target === "ez-dev01" && !countries[settings.country])
  )
    return "Choose a supported country.";
  if (
    release.target === "ez-dev54" &&
    !channelsForCountry(settings.country).some(
      (c) => c.number === settings.channel,
    )
  )
    return "Choose a channel allowed by the selected country.";
  if (
    settings.serial &&
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(settings.serial)
  )
    return "Use a serial of at most 32 letters, numbers, dots, hyphens or underscores, or leave it blank for the chip identity.";
  if (
    encode.encode(settings.ssid).length > 32 ||
    encode.encode(settings.password).length > 63 ||
    settings.ssid.includes("\0") ||
    settings.password.includes("\0") ||
    Boolean(settings.ssid) !== Boolean(settings.password) ||
    (settings.password && encode.encode(settings.password).length < 8)
  )
    return "Enter both an SSID and an 8–63-byte password, or leave both empty for later provisioning.";
  if (
    release.target === "ez-dev01" &&
    settings.pin &&
    !/^\d{6}$/.test(settings.pin)
  )
    return "Enter a six-digit BLE pairing PIN.";
  if (
    release.target === "ez-dev01" &&
    (![1, 2, 3].includes(settings.mode) ||
      encode.encode(settings.prefix).length > 16 ||
      encode.encode(settings.company).length > 64 ||
      settings.prefix.includes("\0") ||
      settings.company.includes("\0"))
  )
    return "Invalid factory mode or branding length.";
  if (
    release.target === "ez-dev54" &&
    !deviceModels.some(
      (option) =>
        option.hardware === settings.hardware && option.code === settings.model,
    )
  )
    return "Choose a supported device model.";
  return "";
}
function varint(value: number) {
  const out: number[] = [];
  do {
    out.push((value & 127) | (value > 127 ? 128 : 0));
    value = Math.floor(value / 128);
  } while (value);
  return out;
}
function rawKey(value: string) {
  return Uint8Array.from(
    atob(value.replace(/-/g, "+").replace(/_/g, "/")),
    (c) => c.charCodeAt(0),
  );
}
/** Fresh X25519 identity for each USB operation; never contacts a server or persists private keys. */
export async function generateFactory(
  settings: FactorySettings,
  release: FirmwareRelease,
  hardwareMac: string,
): Promise<GeneratedFactory> {
  const invalid = validateFactorySettings(settings, release);
  if (invalid) throw new Error(invalid);
  const mac = hardwareMac.replace(/[^0-9a-f]/gi, "").toUpperCase();
  if (!/^[0-9A-F]{12}$/.test(mac) || /^(0{12}|F{12})$/.test(mac))
    throw new Error(
      "The connected device did not report a usable hardware identity.",
    );
  let pin = settings.pin;
  if (release.target === "ez-dev01" && !pin) {
    const random = new Uint32Array(1);
    do {
      crypto.getRandomValues(random);
    } while (random[0] >= 4294000000);
    pin = String(random[0] % 1000000).padStart(6, "0");
  }
  const serial =
    settings.serial || (release.target === "ez-dev54" ? "NRF54-" + mac : mac);
  let keys: CryptoKeyPair;
  try {
    keys = (await crypto.subtle.generateKey({ name: "X25519" }, true, [
      "deriveBits",
    ])) as CryptoKeyPair;
  } catch {
    throw new Error(
      "This browser does not support X25519 factory identity generation. Use current Chrome/Edge or an issued factory binary.",
    );
  }
  const jwk = await crypto.subtle.exportKey("jwk", keys.privateKey);
  if (!jwk.d)
    throw new Error("Could not encode the generated factory identity.");
  const privateKey = rawKey(jwk.d),
    publicKey = new Uint8Array(
      await crypto.subtle.exportKey("raw", keys.publicKey),
    );
  if (privateKey.length !== 32 || publicKey.length !== 32)
    throw new Error("Invalid generated factory identity size.");
  let page: FactoryPage, pairing: object;
  if (release.target === "ez-dev54") {
    const data = new Uint8Array(4096).fill(255),
      v = new DataView(data.buffer);
    data.fill(0, 0, 211);
    v.setUint32(0, 0x455a4631, true);
    v.setUint16(4, 2, true);
    v.setUint16(6, 211, true);
    data.set(encode.encode(serial), 8);
    data.set(publicKey, 41);
    data.set(privateKey, 73);
    data.set(encode.encode(settings.country), 105);
    data.set(encode.encode(settings.ssid), 108);
    data[141] = settings.channel;
    data.set(encode.encode(settings.password), 142);
    v.setUint32(207, crc32(data.slice(0, 207)), true);
    data.fill(0, 256, 272);
    v.setUint32(256, 0x57485a45, true);
    v.setUint16(260, 1, true);
    v.setUint16(262, 16, true);
    data[264] = ["base", "camera", "radar", "gps"].indexOf(settings.hardware);
    v.setUint32(268, crc32(data.slice(256, 268)), true);
    data.fill(0, 288, 336);
    v.setUint32(288, 0x444d5a45, true);
    v.setUint16(292, 1, true);
    v.setUint16(294, 48, true);
    data.set(encode.encode(settings.model), 296);
    v.setUint32(332, crc32(data.slice(288, 332)), true);
    const hmac = await crypto.subtle.importKey(
      "raw",
      privateKey.buffer as ArrayBuffer,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const pop = Array.from(
      new Uint8Array(
        await crypto.subtle.sign(
          "HMAC",
          hmac,
          encode.encode("EZ-CAM01 BLE provisioning PoP v1"),
        ),
      ).slice(0, 16),
      (b) => b.toString(16).padStart(2, "0"),
    ).join("");
    pairing = { ver: "v1", name: "EZ_" + serial, pop, transport: "ble" };
    page = parseFactoryPage(data, "ez-dev54");
  } else {
    const bytes: number[] = [];
    const numeric = (field: number, value: number) =>
      bytes.push(...varint(field << 3), ...varint(value));
    const binary = (field: number, value: Uint8Array) => {
      if (value.length)
        bytes.push(
          ...varint((field << 3) | 2),
          ...varint(value.length),
          ...value,
        );
    };
    numeric(1, settings.mode);
    numeric(2, countries[settings.country]);
    binary(4, encode.encode(serial));
    binary(5, publicKey);
    binary(6, privateKey);
    binary(9, encode.encode(settings.ssid));
    binary(10, encode.encode(settings.password));
    binary(11, encode.encode(pin));
    binary(12, encode.encode(settings.company));
    binary(13, encode.encode(settings.prefix));
    // No fake signature is emitted. This pinned image's existing licensing gates are disabled.
    page = parseFactoryPage(new Uint8Array(bytes), "ez-dev01", true);
    pairing = { serial, pin, transport: "ble" };
  }
  privateKey.fill(0);
  return { page, pairing, serial };
}
