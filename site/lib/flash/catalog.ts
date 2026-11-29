import type { FirmwareRelease } from './firmwares';
export type CatalogRelease = FirmwareRelease;

export function parseFirmwareCatalog(value: unknown): CatalogRelease[] {
  const releases = (value as { firmwares?: CatalogRelease[] })?.firmwares;
  if (!Array.isArray(releases) || releases.length > 100) throw new Error('Invalid firmware catalog.');
  const ids = new Set<string>();
  for (const r of releases) {
    if (!r || !r.$id || ids.has(r.$id) || !r.target || !r.variant || !r.version || !Array.isArray(r.manifest?.artifacts)) throw new Error('Invalid firmware version.');
    ids.add(r.$id);
    for (const a of r.manifest.artifacts) {
      if (!a.fileId || !Number.isSafeInteger(a.size) || a.size <= 0 || a.size > 16 * 1024 * 1024 || !/^[a-f0-9]{64}$/i.test(a.sha256)) throw new Error('Invalid firmware artifact.');
    }
  }
  // The maintained catalog may also contain OTA-only entries; never offer those for factory flashing.
  return releases.filter(r => r.target === 'ez-dev54'
    ? (!r.manifest.chip || r.manifest.chip === 'nrf54l15') && r.manifest.artifacts.length === 1 && r.manifest.artifacts[0].role === 'host'
    : r.target === 'ez-dev01' && r.manifest.chip === 'esp32s3' && ['8MB', '16MB'].includes(r.manifest.flashSettings?.flash_size || '') &&
      (r.manifest.artifacts.filter(a => a.role === 'factory-image').length === 1 ||
       ['bootloader', 'partition-table', 'application', 'ota-data'].every(role => r.manifest.artifacts.filter(a => a.role === role).length === 1)));
}
export function validateDownloads(value: unknown, release: FirmwareRelease, base: string, projectId: string): Record<string, string> {
  const urls = (value as { urls?: Record<string, string> })?.urls;
  if (!urls) throw new Error('Missing authorized firmware downloads.');
  const expected = new URL(base);
  for (const artifact of release.manifest.artifacts) {
    const url = new URL(urls[artifact.fileId]);
    if (url.origin !== expected.origin || !url.pathname.startsWith(expected.pathname.replace(/\/$/, '') + '/devices/firmware-download/') ||
        url.username || url.password || url.hash || !url.searchParams.get('secret') || url.searchParams.get('project') !== projectId)
      throw new Error('Invalid authorized firmware download.');
  }
  return urls;
}
