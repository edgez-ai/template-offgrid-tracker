# Tracker flash station

The home page, /flash/ and the old topology link open one USB workstation.
The invitation link remains available for existing mobile users. Create the project team **Tracker Flash Operators** with ID
`tracker-flash-operators` in Appwrite administration. Add operators as ordinary
members. The Function checks the account JWT, enabled status and confirmed team
membership via the current user session on every catalog, download and enrollment
request. Removing membership blocks new requests. Previously issued download
links remain usable until expiry. Keep this team reserved, and disable the
station before deleting it. Account names, labels and preferences grant no access.
Use a secure origin, email OTP and a supported desktop browser.

## New devices

1. Publish a supported factory release in the project firmware catalog. Select
   **New device**, choose the model and network settings and use a unique serial
   or leave it blank for the chip-derived identity.
2. Select USB and keep the device connected through verification. The browser
   uses the serial from the generated factory page. Only after the driver
   returns success does it request an unbound MQTT Device with an empty ACL.
   The server trusts the authorized station to attest USB success. This is
   not hardware attestation or proof of network registration. Use maintenance
   modes only for existing devices. They do not create or bind records.
3. Save and print the QR before closing. Attach it to the device and clear the
   station. The label carries a version, project, device ID and random 256-bit
   value. Only a SHA-256 digest goes to enrollment. Keep factory backups and BLE
   pairing information separate from the label. This does not issue MQTT
   credentials. Existing mobile BLE provisioning remains separate.
4. Ask EdgeZ Tracker in ChatGPT to bind the QR. Supply the decoded label if
   the client cannot decode the image. Verify the serial and account on the
   EdgeZ confirmation screen. A bound label cannot transfer ownership.
   Ask Tracker to release the device from the current owner's account and
   confirm before transferring it. The original label then works again.
   Anyone with a copy can claim an unbound unit, including a previous holder.
   Protect the label and coordinate handover. This changes device read/update
   access only. It does not wipe the unit, revoke radio credentials, or migrate
   independent historical telemetry permissions.

Serial conflicts never overwrite a device. If USB passes but enrollment fails,
check the project before another attempt. The browser cannot regenerate a lost
label from the digest. Do not delete an existing device or repeat a flash to
recover a lost label.

## Deployment

Deploy the accompanying Edge Platform changes and review/apply
`internal/nativeapi/contextforge_claim_audit.sql` after the rule audit migration.
Enable `EDGEZ_TRACKER_CLAIM_PROJECT` for exactly the station project. Reconnect
Tracker for `devices.claim`. Confirmation uses the browser session that authorized
Tracker. Do not enable the station against an older API. Test rejection of a
second claimant, release by a non-owner and stale confirmations before rollout.

Deploy the Function with users execution, devices.read, devices.write and
files.read plus its existing ingest scopes. The dynamic key stays server-side.
Build with APPWRITE_PUBLIC_ENDPOINT and APPWRITE_PROJECT_ID. Set
OFFGRID_TRACKER_FUNCTION_ID if the function ID differs from offgrid-tracker.
Run npm ci, npm run typecheck, npm test and npm run build in site, and npm ci
and npm run check in function.

## USB support

ESP32-S3 uses esptool-js 0.7.1 at 921600 baud, the exact IDF segment map, mandatory
readback and the Espressif RTS reset pulse. 8 MB/16 MB bundles are supported;
factory ranges only are written, without whole-chip erase. A raw OTA app alone is
never offered as a factory bundle. Secure Boot/encrypted flash require the
manufacturing programmer. Downloads/hash/stub validation happen after explicit
USB selection and before programming.

nRF54L15 follows daplink_debugger2/docs/index.html: local licensed DAPjs runtime,
CMSIS-DAP v1 WebHID (CH32V203 1a86:5021), 14-word RRAM transfers with 1 KiB TAR
boundaries, protection restoration, full readback and reset only on success.
Factory/UICR ranges are excluded. This is host initial programming, not radar OTA
or nRF self-OTA. The v2 WinUSB/bulk probe is not supported.

Validate with `npm test && npm run typecheck && npm run build`. The build checks
that the static Flash route and bundled ESP32 stub assets exist. Use HTTPS and
desktop Chrome/Edge. Physical flashing is separate manual verification. Firmware
licensing/notices remain with the firmware distribution, not this app source.

Factory data can be supplied as a separate per-device local binary during the
same flash. It is never uploaded into shared firmware versions or persisted by
the page. ESP32 uses the pinned producer's FactoryData protobuf; the factory
address/size/type come from the downloaded, hash-verified partition table. nRF54
uses its CRC-v2 4096-byte factory page at 0x165000. The firmware and selected
factory page must both pass readback before reset. Preserve mode keeps existing factory data; Generate and Import modes replace
only its verified per-device page. The selected file is cleared after every run
to reduce accidental identity reuse. UICR and all unrelated data remain excluded.
The page can generate fresh X25519 factory identities from settings in the browser,
using the connected chip identity for the serial by default. Country/channel data
uses the existing mobile regulatory map. nRF pairing data uses the firmware's
HMAC-SHA256 PoP derivation. Private factory and pairing backups are available as
local browser downloads; neither keys nor settings are sent to the server.
ESP32 generation is limited to the exact hash-pinned test-476dcdb-8mb profile,
whose producer snapshot already disables its legacy license checks. No firmware
licensing behavior is modified, no fake signatures are emitted, and no signing
key is introduced. Other ESP32 versions require issued factory files until their
producer contract is explicitly supported.

The Flash action has no variant-typing confirmation or extra confirm dialog.
Browser USB permission selection and automatic chip/format/security checks remain.

Device model stores the firmware codes: `EZ-DEV54` (base),
`EZ-DEV54-GPS` (collar), and `EZ-DEV54-CAM` (camera). The default is `EZ-DEV54`.
The generator writes the selected code verbatim into the CRC-protected model
extension; display labels are not serialized as model identifiers.

Device model is a single selector labeled with the hardware option: Base sensor, Camera, External IWRL6432 radar, or GPS. Selection sets both hardware and canonical model fields together. Base and external radar use `EZ-DEV54` (the producer has no separate radar model code), Camera uses `EZ-DEV54-CAM`, and GPS uses `EZ-DEV54-GPS`. Mismatched hardware/model combinations are rejected before generation.
