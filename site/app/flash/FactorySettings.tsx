"use client";
import {
  deviceModelCodes,
  type FactorySettings,
} from "../../lib/flash/factory-generator";
import {
  halowCountries,
  channelsForCountry,
} from "../../lib/flash/halow-channels";
export default function FactorySettingsForm({
  value,
  onChange,
  target,
  disabled,
}: {
  value: FactorySettings;
  onChange: (value: FactorySettings) => void;
  target: string;
  disabled: boolean;
}) {
  const change = <K extends keyof FactorySettings>(
    key: K,
    next: FactorySettings[K],
  ) => onChange({ ...value, [key]: next });
  const countries = halowCountries.filter(
    (c) =>
      target === "ez-dev54" ||
      ["US", "CA", "JP", "AU", "NZ", "EU"].includes(c.code),
  );
  return (
    <fieldset disabled={disabled} className="factory-settings">
      <legend>Factory settings</legend>
      <label>
        Serial (optional)
        <input
          value={value.serial}
          maxLength={32}
          autoComplete="off"
          placeholder="Use the connected chip identity"
          onChange={(e) => change("serial", e.target.value)}
        />
      </label>
      <label>
        Country
        <select
          value={value.country}
          onChange={(e) =>
            onChange({
              ...value,
              country: e.target.value,
              channel: channelsForCountry(e.target.value)[0]?.number || 0,
            })
          }
        >
          <option value="">Choose country</option>
          {countries.map((c) => (
            <option key={c.code} value={c.code}>
              {c.name} ({c.code})
            </option>
          ))}
        </select>
      </label>
      {target === "ez-dev54" ? (
        <>
          <label>
            HaLow channel
            <select
              value={value.channel}
              onChange={(e) => change("channel", Number(e.target.value))}
            >
              <option value={0}>Choose channel</option>
              {channelsForCountry(value.country).map((c) => (
                <option key={c.number} value={c.number}>
                  {c.number} · {c.frequencyMHz} MHz
                </option>
              ))}
            </select>
          </label>
          <label>
            Hardware option
            <select
              value={value.hardware}
              onChange={(e) =>
                change(
                  "hardware",
                  e.target.value as FactorySettings["hardware"],
                )
              }
            >
              <option value="base">Base sensor</option>
              <option value="camera">Camera</option>
              <option value="radar">External IWRL6432 radar</option>
              <option value="gps">GPS</option>
            </select>
          </label>
          <label>
            Device model
            <select
              value={value.model}
              onChange={(e) => change("model", e.target.value)}
            >
              {deviceModelCodes.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          </label>
        </>
      ) : (
        <>
          <label>
            Network mode
            <select
              value={value.mode}
              onChange={(e) => change("mode", Number(e.target.value))}
            >
              <option value={1}>HaLow mesh</option>
              <option value={2}>HaLow station</option>
              <option value={3}>Wi-Fi</option>
            </select>
          </label>
          <label>
            Device prefix
            <input
              value={value.prefix}
              maxLength={16}
              onChange={(e) => change("prefix", e.target.value)}
            />
          </label>
          <label>
            Company name (optional)
            <input
              value={value.company}
              maxLength={64}
              onChange={(e) => change("company", e.target.value)}
            />
          </label>
          <label>
            BLE PIN (optional)
            <input
              type="password"
              inputMode="numeric"
              value={value.pin}
              maxLength={6}
              autoComplete="new-password"
              placeholder="Generate a fresh six-digit PIN"
              onChange={(e) => change("pin", e.target.value.replace(/\D/g, ""))}
            />
          </label>
        </>
      )}
      <label>
        Network SSID (optional)
        <input
          value={value.ssid}
          autoComplete="off"
          onChange={(e) => change("ssid", e.target.value)}
        />
      </label>
      <label>
        Network password (optional)
        <input
          type="password"
          value={value.password}
          autoComplete="new-password"
          onChange={(e) => change("password", e.target.value)}
        />
      </label>
      <p className="flash-hint">
        Leave network credentials empty to provision later. Each flash generates
        a fresh private identity and replaces the selected device’s factory
        page. Settings and keys stay in this browser.
      </p>
    </fieldset>
  );
}
