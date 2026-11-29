export type ArtifactRole =
    | 'application-ota'
    | 'factory-image'
    | 'factory-data'
    | 'esp32-ota'
    | 'radar-ota'
    | 'mqtt-ota'
    | 'host'
    | 'bootloader'
    | 'partition-table'
    | 'application'
    | 'ota-data';
export type Artifact = {
    role: ArtifactRole;
    fileId: string;
    size: number;
    sha256: string;
    offset?: number;
};
export type FirmwareManifest = {
    artifacts: Artifact[];
    flashSegments?: { role: ArtifactRole; offset: number; size: number; sha256: string }[];
    chip?: string;
    flashSettings?: { flash_mode: string; flash_size: string; flash_freq: string };
};
export type FirmwareRelease = {
    $id: string;
    target: string;
    variant: string;
    version: string;
    notes: string;
    manifest: FirmwareManifest;
};

export async function digest(data: ArrayBuffer): Promise<string> {
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)), (b) =>
        b.toString(16).padStart(2, '0')
    ).join('');
}

