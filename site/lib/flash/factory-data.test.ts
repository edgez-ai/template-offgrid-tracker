import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseFactoryPage,
  crc32,
  espFactoryAddress,
  attachEspFactory,
  nrfFactorySegment,
} from "./factory-data";
import type { LoadedArtifact } from "./firmware-flash";
function nrfPage() {
  const bytes = new Uint8Array(4096).fill(255),
    v = new DataView(bytes.buffer);
  bytes.fill(0, 0, 211);
  v.setUint32(0, 0x455a4631, true);
  v.setUint16(4, 2, true);
  v.setUint16(6, 211, true);
  bytes.set(new TextEncoder().encode("TEST-ONLY"), 8);
  bytes.fill(1, 41, 73);
  bytes.fill(2, 73, 105);
  bytes.set([85, 83], 105);
  bytes[141] = 1;
  v.setUint32(207, crc32(bytes.slice(0, 207)), true);
  return bytes;
}
function varint(n: number) {
  const out: number[] = [];
  do {
    out.push((n & 127) | (n > 127 ? 128 : 0));
    n = Math.floor(n / 128);
  } while (n);
  return out;
}
function proto() {
  const out: number[] = [8, 1, 16, 1];
  for (const [tag, value] of [
    [4, "TEST-ONLY"],
    [5, new Uint8Array(32).fill(1)],
    [6, new Uint8Array(32).fill(2)],
    [7, new Uint8Array(64).fill(3)],
    [11, "123456"],
  ] as [number, string | Uint8Array][]) {
    const bytes =
      typeof value === "string" ? new TextEncoder().encode(value) : value;
    out.push(...varint((tag << 3) | 2), ...varint(bytes.length), ...bytes);
  }
  return new Uint8Array(out);
}
function table(offset = 0x7e3000): LoadedArtifact {
  const data = new Uint8Array(64).fill(255),
    v = new DataView(data.buffer);
  data.fill(0, 0, 32);
  v.setUint16(0, 0x50aa, true);
  data[2] = 1;
  data[3] = 0x40;
  v.setUint32(4, offset, true);
  v.setUint32(8, 4096, true);
  data.set(new TextEncoder().encode("factory_data"), 12);
  return {
    artifact: {
      role: "partition-table",
      fileId: "table",
      size: data.length,
      sha256: "a".repeat(64),
      offset: 0x8000,
    },
    data,
  };
}
test("nRF factory page uses exact CRC-v2 format and the authoritative reserved page only", () => {
  const input = nrfPage(),
    page = parseFactoryPage(input, "ez-dev54");
  assert.equal(page.serial, "TEST-ONLY");
  assert.equal(nrfFactorySegment(page).address, 0x165000);
  input[73] ^= 1;
  assert.throws(() => parseFactoryPage(input, "ez-dev54"), /CRC/);
  assert.throws(
    () => parseFactoryPage(new Uint8Array(211), "ez-dev54"),
    /complete/,
  );
  assert.throws(() => parseFactoryPage(proto(), "ez-dev54"));
});
test("ESP factory protobuf is target-specific and never accepts an app or nRF image", () => {
  const page = parseFactoryPage(proto(), "ez-dev01");
  assert.equal(page.data.length, 4096);
  assert.equal(page.serial, "TEST-ONLY");
  assert.throws(() => parseFactoryPage(nrfPage(), "ez-dev01"));
  assert.throws(() => parseFactoryPage(new Uint8Array(4097), "ez-dev01"));
  assert.throws(
    () => parseFactoryPage(new Uint8Array([8, 1, 16, 1]), "ez-dev01"),
    /identity/,
  );
});
test("ESP factory offset is derived from the verified partition table, never a user-entered address", async () => {
  const loaded = [table()],
    page = parseFactoryPage(proto(), "ez-dev01");
  assert.equal(espFactoryAddress(loaded), 0x7e3000);
  const combined = await attachEspFactory(loaded, page);
  assert.equal(combined[1].artifact.offset, 0x7e3000);
  assert.equal(combined[1].artifact.role, "factory-data");
  assert.equal(combined[1].artifact.size, 4096);
  assert.throws(() => espFactoryAddress([]), /partition/);
  const wrong = table();
  wrong.data[3] = 2;
  assert.throws(() => espFactoryAddress([wrong]), /Unsupported/);
  await assert.rejects(
    attachEspFactory(loaded, parseFactoryPage(nrfPage(), "ez-dev54")),
    /mismatch/,
  );
});

test("combined ESP32 programming verifies factory bytes before the single reset", async () => {
  const { flashEsp } = await import("./firmware-flash");
  const { digest } = await import("./firmwares");
  const entries: LoadedArtifact[] = [
    {
      artifact: {
        role: "bootloader",
        fileId: "b",
        offset: 0,
        size: 4,
        sha256: "",
      },
      data: new Uint8Array([1, 2, 3, 4]),
    },
    table(),
    {
      artifact: {
        role: "application",
        fileId: "a",
        offset: 0x10000,
        size: 4,
        sha256: "",
      },
      data: new Uint8Array([4, 3, 2, 1]),
    },
    {
      artifact: {
        role: "ota-data",
        fileId: "o",
        offset: 0x7c0000,
        size: 4,
        sha256: "",
      },
      data: new Uint8Array([2, 2, 2, 2]),
    },
  ];
  for (const entry of entries)
    entry.artifact.sha256 = await digest(entry.data.buffer as ArrayBuffer);
  const combined = await attachEspFactory(
    entries,
    parseFactoryPage(proto(), "ez-dev01"),
  );
  let reads = 0,
    resets = 0,
    corrupt = false;
  const loader = {
    main: async () => {},
    chip: { CHIP_NAME: "ESP32-S3", readMac: async () => "a1:22:33:44:55:66" },
    detectFlashSize: async () => "8MB",
    getSecurityInfo: async () => ({ parsedFlags: {}, flashCryptCnt: 0 }),
    writeFlash: async (options: {
      eraseAll: boolean;
      fileArray: { address: number }[];
    }) => {
      assert.equal(options.eraseAll, false);
      assert.ok(options.fileArray.some((item) => item.address === 0x7e3000));
    },
    readFlash: async (address: number) => {
      reads++;
      const bytes = combined
        .find((item) => item.artifact.offset === address)!
        .data.slice();
      if (corrupt && address === 0x7e3000) bytes[0] ^= 1;
      return bytes;
    },
    after: async () => {
      assert.equal(reads, 5);
      resets++;
    },
  };
  const release = {
    target: "ez-dev01",
    manifest: { chip: "esp32s3", flashSettings: { flash_size: "8MB" } },
  } as import("./firmwares").FirmwareRelease;
  await flashEsp(
    loader as unknown as import("esptool-js").ESPLoader,
    release,
    entries,
    new AbortController().signal,
    () => {},
    () => {},
    async (mac) => {
      assert.equal(mac, "a1:22:33:44:55:66");
      return parseFactoryPage(proto(), "ez-dev01");
    },
  );
  assert.equal(resets, 1);
  reads = 0;
  resets = 0;
  corrupt = true;
  await assert.rejects(
    flashEsp(
      loader as unknown as import("esptool-js").ESPLoader,
      release,
      combined,
      new AbortController().signal,
      () => {},
    ),
    /readback/,
  );
  assert.equal(resets, 0);
});
test("combined nRF54 programming includes the factory page and cannot resume on its readback failure", async () => {
  const { flashNrf } = await import("./firmware-flash");
  for (const corrupt of [false, true]) {
    const memory = new Uint8Array(0x166000);
    let address = 0,
      resumed = false,
      reset = false,
      protectedMode = true,
      factoryRead = false;
    const core = {
      connect: async () => {},
      enableDebug: async () => {},
      halt: async () => {},
      readMem32: async (a: number) => (a === 0xffc31c ? 0x54b15 : 1),
      writeMem32: async (_a: number, v: number) => {
        protectedMode = v === 0;
      },
      writeAPCommand: (a: number, v: number) => ({ a, v }),
      transferSequence: async (commands: unknown[]) => {
        address = (commands[1] as { v: number }).v;
      },
      proxy: {
        transferBlock: async (
          _p: number,
          _r: number,
          value: Uint32Array | number,
        ) => {
          if (typeof value !== "number") {
            memory.set(
              new Uint8Array(value.buffer, value.byteOffset, value.byteLength),
              address,
            );
            return new Uint32Array();
          }
          const data = memory.slice(address, address + value * 4);
          if (address >= 0x165000) {
            factoryRead = true;
            if (corrupt) data[0] ^= 1;
          }
          return new Uint32Array(data.buffer);
        },
      },
      softReset: async () => {
        assert.ok(factoryRead);
        reset = true;
      },
      resume: async () => {
        resumed = true;
      },
    };
    const segments = [
      { address: 0, data: new Uint8Array(16) },
      nrfFactorySegment(parseFactoryPage(nrfPage(), "ez-dev54")),
    ];
    if (corrupt) {
      await assert.rejects(
        flashNrf(core, segments, new AbortController().signal, () => {}),
        /mismatch/,
      );
      assert.equal(resumed, false);
      assert.equal(reset, false);
    } else {
      await flashNrf(core, segments, new AbortController().signal, () => {});
      assert.ok(resumed && reset);
    }
    assert.ok(protectedMode);
  }
});
