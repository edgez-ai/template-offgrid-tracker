import assert from "node:assert/strict";
import { test } from "node:test";
import {
  webcrypto,
  createPrivateKey,
  createPublicKey,
  createHmac,
} from "node:crypto";
import {
  generateFactory,
  validateFactorySettings,
  defaultFactorySettings,
  supportsLocalFactory,
  deviceModels,
} from "./factory-generator";
import type { FirmwareRelease } from "./firmwares";
Object.defineProperty(globalThis, "crypto", {
  value: webcrypto,
  configurable: true,
});
const nrf = {
  target: "ez-dev54",
  variant: "xiao-nrf54l15-ti-baud-test",
  version: "test-20261129-ti-baud",
  manifest: { artifacts: [] },
} as unknown as FirmwareRelease;
const esp = {
  target: "ez-dev01",
  variant: "esp32s3-mm6108-8mb",
  version: "test-476dcdb-8mb",
  manifest: {
    artifacts: [
      {
        role: "application-ota",
        sha256:
          "b3a635cbbe81836d2a2d4a71a39430ed077b2bb10e467bbee40e43079e71b703",
      },
    ],
  },
} as unknown as FirmwareRelease;
const settings = { ...defaultFactorySettings, country: "EU", channel: 1 };
test("generation validates country, credentials, target profile and regulatory channel before keys", async () => {
  assert.equal(validateFactorySettings(settings, nrf), "");
  assert.ok(validateFactorySettings({ ...settings, country: "XX" }, nrf));
  assert.ok(validateFactorySettings({ ...settings, channel: 250 }, nrf));
  assert.ok(
    validateFactorySettings(
      { ...settings, ssid: "network", password: "short" },
      nrf,
    ),
  );
  assert.ok(!supportsLocalFactory({ ...esp, version: "unverified" }));
  assert.ok(
    !supportsLocalFactory({
      ...esp,
      manifest: {
        artifacts: [
          {
            role: "application-ota",
            fileId: "a",
            size: 1,
            sha256: "a".repeat(64),
          },
        ],
      },
    }),
  );
  await assert.rejects(
    generateFactory(settings, esp, "00:00:00:00:00:00"),
    /identity/,
  );
});
test("nRF identity matches OpenSSL X25519 and official HMAC pairing derivation", async () => {
  const generated = await generateFactory(settings, nrf, "c1:22:33:44:55:66");
  assert.equal(generated.serial, "NRF54-C12233445566");
  const data = generated.page.data;
  const key = createPrivateKey({
    key: Buffer.concat([
      Buffer.from("302e020100300506032b656e04220420", "hex"),
      Buffer.from(data.slice(73, 105)),
    ]),
    format: "der",
    type: "pkcs8",
  });
  const pub = createPublicKey(key)
    .export({ format: "der", type: "spki" })
    .subarray(-32);
  assert.equal(Buffer.compare(pub, Buffer.from(data.slice(41, 73))), 0);
  const expected = createHmac("sha256", data.slice(73, 105))
    .update("EZ-CAM01 BLE provisioning PoP v1")
    .digest("hex")
    .slice(0, 32);
  assert.equal((generated.pairing as { pop: string }).pop, expected);
  const second = await generateFactory(settings, nrf, "c1:22:33:44:55:67");
  assert.ok(
    !Buffer.from(data.slice(73, 105)).equals(
      Buffer.from(second.page.data.slice(73, 105)),
    ),
  );
});
test("pinned ESP32 factory generation emits protobuf identity and a valid fresh BLE PIN", async () => {
  const generated = await generateFactory(settings, esp, "a1:22:33:44:55:66");
  assert.equal(generated.page.format, "esp32-protobuf");
  assert.equal(generated.page.data.length, 4096);
  assert.equal(generated.serial, "A12233445566");
  assert.match((generated.pairing as { pin: string }).pin, /^\d{6}$/);
  const chosen = await generateFactory(
    { ...settings, pin: "234567", serial: "UNIT-TEST" },
    esp,
    "a1:22:33:44:55:66",
  );
  assert.equal((chosen.pairing as { pin: string }).pin, "234567");
  assert.equal(chosen.serial, "UNIT-TEST");
});

test("generates exact firmware model codes and rejects display labels", async () => {
  assert.equal(defaultFactorySettings.model, "EZ-DEV54");
  for (const label of ["base", "collar", "camera"]) {
    assert.ok(validateFactorySettings({ ...settings, model: label }, nrf));
  }
  for (const { code, hardware } of deviceModels) {
    const generated = await generateFactory(
      { ...settings, hardware, model: code },
      nrf,
      "c1:22:33:44:55:66",
    );
    const stored = new TextDecoder()
      .decode(generated.page.data.slice(296, 329))
      .replace(/\0.*$/s, "");
    assert.equal(stored, code);
    assert.equal(
      generated.page.data[264],
      ["base", "camera", "radar", "gps"].indexOf(hardware),
    );
  }
});

test("rejects hardware that disagrees with the selected device model", () => {
  assert.ok(
    validateFactorySettings(
      { ...settings, hardware: "camera", model: "EZ-DEV54-GPS" },
      nrf,
    ),
  );
  assert.ok(
    validateFactorySettings(
      { ...settings, hardware: "gps", model: "EZ-DEV54" },
      nrf,
    ),
  );
});
