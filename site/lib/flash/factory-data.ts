import type { LoadedArtifact, Segment } from "./firmware-flash";
import { digest } from "./firmwares";
export type FactoryPage = {
  data: Uint8Array;
  serial: string;
  format: "esp32-protobuf" | "nrf54-crc-v2";
};
const decoder = new TextDecoder("utf-8", { fatal: true });
export function crc32(data: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function cString(data: Uint8Array) {
  const end = data.indexOf(0);
  if (end < 0) throw new Error("Unterminated factory identity string.");
  return decoder.decode(data.slice(0, end));
}
/** No logging, browser persistence, shared-catalog upload, key generation or signing. */
export function parseFactoryPage(
  input: Uint8Array,
  target: string,
  allowUnsignedEsp = false,
): FactoryPage {
  if (!input.length || input.length > 4096)
    throw new Error("Factory data must fit one 4096-byte page.");
  const data = new Uint8Array(4096).fill(255);
  data.set(input);
  if (target === "ez-dev54") {
    if (input.length !== 4096)
      throw new Error(
        "nRF54 requires the complete 4096-byte factory page, including extensions.",
      );
    const view = new DataView(data.buffer);
    // firmware/scripts/factory_data.py FORMAT: <IHH33s32s32s3s33sB65sI
    if (
      view.getUint32(0, true) !== 0x455a4631 ||
      view.getUint16(4, true) !== 2 ||
      view.getUint16(6, true) !== 211 ||
      crc32(data.slice(0, 207)) !== view.getUint32(207, true)
    )
      throw new Error("Invalid nRF54 factory v2 header or CRC.");
    const serial = cString(data.slice(8, 41)),
      country = cString(data.slice(105, 108)),
      ssid = cString(data.slice(108, 141)),
      password = cString(data.slice(142, 207));
    if (
      !serial ||
      !/^[A-Z]{2}$/.test(country) ||
      !data.slice(41, 73).some(Boolean) ||
      !data.slice(73, 105).some(Boolean) ||
      !data[141] ||
      Boolean(ssid) !== Boolean(password) ||
      (password &&
        (new TextEncoder().encode(password).length < 8 ||
          new TextEncoder().encode(password).length > 63))
    )
      throw new Error("Invalid nRF54 factory identity or network fields.");
    return { data, serial, format: "nrf54-crc-v2" };
  }
  if (target !== "ez-dev01") throw new Error("Unsupported factory target.");
  // edge-device-esp32-internal/main/proto/factory_data.proto, stored raw in factory_data.
  let end = data.length;
  while (end && data[end - 1] === 255) end--;
  let offset = 0;
  const fields = new Map<number, number | Uint8Array>();
  function varint() {
    let value = 0;
    for (let shift = 0; shift <= 28; shift += 7) {
      if (offset >= end) throw new Error("Truncated ESP32 factory protobuf.");
      const byte = data[offset++];
      if (shift === 28 && byte > 15)
        throw new Error("Oversized factory protobuf value.");
      value += (byte & 127) * 2 ** shift;
      if (!(byte & 128)) return value;
    }
    throw new Error("Invalid factory protobuf value.");
  }
  const numeric = new Set([1, 2, 15, 17]);
  const binary = new Set([4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 16]);
  while (offset < end) {
    const tag = varint(),
      field = tag >>> 3,
      wire = tag & 7;
    if (fields.has(field)) throw new Error("Duplicate factory protobuf field.");
    if (wire === 0 && numeric.has(field)) fields.set(field, varint());
    else if (wire === 2 && binary.has(field)) {
      const length = varint();
      if (length > end - offset)
        throw new Error("Truncated factory protobuf field.");
      fields.set(field, data.slice(offset, offset + length));
      offset += length;
    } else
      throw new Error(
        "Factory binary does not match this ESP32 firmware format.",
      );
  }
  const bytes = (field: number) =>
    fields.get(field) instanceof Uint8Array
      ? (fields.get(field) as Uint8Array)
      : new Uint8Array();
  const text = (field: number, max: number) => {
    const value = bytes(field);
    if (value.length > max || value.includes(0))
      throw new Error("Invalid factory text field.");
    return decoder.decode(value);
  };
  const serial = text(4, 64),
    prefix = text(13, 16),
    pin = text(11, 6);
  text(9, 32);
  text(10, 64);
  text(12, 64);
  const logo = bytes(16),
    logoSize = fields.get(17) || 0,
    mime = fields.get(15) || 0;
  if (
    ![1, 2, 3].includes(Number(fields.get(1))) ||
    ![1, 2, 3, 4, 5, 6].includes(Number(fields.get(2))) ||
    (!serial && !prefix) ||
    !/^\d{6}$/.test(pin) ||
    bytes(5).length !== 32 ||
    bytes(6).length !== 32 ||
    !bytes(6).some(Boolean) ||
    (bytes(7).length !== 64 && !(allowUnsignedEsp && bytes(7).length === 0)) ||
    (bytes(8).length !== 0 && bytes(8).length !== 32) ||
    logo.length > 3072 ||
    logoSize !== logo.length ||
    (logo.length ? ![1, 2, 3].includes(Number(mime)) : mime !== 0)
  )
    throw new Error("Incomplete or invalid issued ESP32 factory identity.");
  return {
    data,
    serial: serial || `${prefix} (MAC-derived serial)`,
    format: "esp32-protobuf",
  };
}
/** Resolve the factory page from the exact, hash-verified IDF partition table. */
export function espFactoryAddress(loaded: LoadedArtifact[]) {
  const table = loaded.find(
    (item) => item.artifact.role === "partition-table",
  )?.data;
  if (!table) throw new Error("Missing verified ESP-IDF partition table.");
  let address: number | undefined;
  for (let offset = 0; offset + 32 <= table.length; offset += 32) {
    const view = new DataView(table.buffer, table.byteOffset + offset, 32);
    if (view.getUint16(0, true) !== 0x50aa) break;
    const label = decoder
      .decode(table.slice(offset + 12, offset + 28))
      .replace(/\0.*$/s, "");
    if (label !== "factory_data") continue;
    if (
      address !== undefined ||
      table[offset + 2] !== 1 ||
      table[offset + 3] !== 0x40 ||
      view.getUint32(8, true) !== 4096 ||
      view.getUint32(4, true) % 4096 ||
      view.getUint32(28, true) !== 0
    )
      throw new Error("Unsupported or ambiguous factory_data partition.");
    address = view.getUint32(4, true);
  }
  if (address === undefined)
    throw new Error("This release has no supported factory_data partition.");
  return address;
}
export async function attachEspFactory(
  loaded: LoadedArtifact[],
  page: FactoryPage,
): Promise<LoadedArtifact[]> {
  if (page.format !== "esp32-protobuf")
    throw new Error("Factory data target mismatch.");
  const offset = espFactoryAddress(loaded);
  return [
    ...loaded,
    {
      artifact: {
        role: "factory-data",
        fileId: "local-device-factory",
        offset,
        size: 4096,
        sha256: await digest(page.data.buffer as ArrayBuffer),
      },
      data: page.data,
    },
  ];
}
export function nrfFactorySegment(page: FactoryPage): Segment {
  if (page.format !== "nrf54-crc-v2")
    throw new Error("Factory data target mismatch.");
  // firmware/zephyr/factory_data.overlay and firmware/scripts/factory_data.py.
  return { address: 0x165000, data: page.data };
}
