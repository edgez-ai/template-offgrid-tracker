# Next.js operator portal

The Next.js client uses Appwrite email OTP sessions. It reads native status and
topology from the Devices API, current telemetry from TablesDB, and sensor history from Time Series.
Appwrite permissions restrict both data paths to the signed-in user. The
Function is not used for dashboard reads.
The Site lists Devices but never creates them or MQTT credentials. Onboarding
is exclusively available from the React Native app over BLE.

On desktop, the authenticated dashboard uses a master-detail layout with the
device list on the left and the selected device's current reading, multi-sensor
history chart, statistics, and recent raw MQTT readings on the right.
Sensor fields are discovered dynamically and operators can overlay any
combination in one chart. On mobile, devices are
shown as app-style cards and selecting one opens a full-screen detail view.
Both layouts require an explicit confirmation before deleting the selected
device through the authenticated Appwrite Devices API. The detail view also
draws the selected device's direct HaLow links from the Devices API topology
projection requested with `includeTopology=true`. Only links whose gateway report arrived within
the last two minutes are displayed.
The authenticated `/topology` page renders those same recent links as an
interactive force-directed network graph. Operators can pan, zoom, drag and
inspect devices, filter the graph by profile, compare RF RSSI, and see unresolved
HaLow peers alongside provisioned devices without requiring a Neo4j database.
HT-HC33 details also show the running firmware version and offer MQTT OTA from
the latest release of `APPWRITE_VCS_REPOSITORY_URL`, the repository used for
the current Appwrite Site deployment.
Appwrite filters device reads by the permissions assigned at creation, so the
portal only lists Devices readable by the signed-in creator.

## Authenticated Web flash

`/flash/` requires the existing Appwrite session and is linked only after sign-in.
Firmware versions are maintained in the same project's Devices → Firmwares;
artifacts remain private in Appwrite Storage. No public catalog or GitHub firmware
release is required. Nothing registers Devices or changes their credentials.

The existing MQTT Function exposes `firmware.list` and `firmware.downloads` for
project users. It verifies the injected user JWT with Appwrite Auth before using
its server-only dynamic key for native catalog reads and one-hour download
capabilities. It never accepts a caller-selected project or arbitrary URL. The
browser receives no API key. Configure `OFFGRID_TRACKER_FUNCTION_ID` if the existing
Function ID differs from `offgrid-tracker`; deploy Function and Site together.
The Function needs its existing `devices.read` and `files.read` scopes and
`users` execution permission; no new key or broader scopes are required.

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
