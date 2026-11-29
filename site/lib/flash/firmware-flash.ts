import { espFactoryAddress, attachEspFactory, type FactoryPage } from './factory-data';
import { digest, type FirmwareRelease, type Artifact } from './firmwares';
export type Segment = { address: number; data: Uint8Array };
export type LoadedArtifact = { artifact: Artifact; data: Uint8Array };
export function parseHostHex(text: string): Segment[] {
    let upper = 0,
        eof = false;
    const segments: Segment[] = [];
    for (const line of text
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)) {
        if (eof || !/^:[0-9a-f]+$/i.test(line) || line.length % 2 !== 1)
            throw new Error('Invalid Intel HEX record.');
        const raw = Uint8Array.from(line.slice(1).match(/../g) || [], (b) => parseInt(b, 16));
        if (raw.length < 5 || raw.length !== raw[0] + 5 || raw.reduce((a, b) => a + b, 0) % 256)
            throw new Error('Invalid Intel HEX checksum or length.');
        const count = raw[0],
            address = raw[1] * 256 + raw[2],
            type = raw[3],
            data = raw.slice(4, 4 + count);
        if (type === 0 && count) segments.push({ address: upper + address, data });
        else if (type === 1 && count === 0 && address === 0) eof = true;
        else if ((type === 2 || type === 4) && count === 2 && address === 0)
            upper = (data[0] * 256 + data[1]) * (type === 2 ? 16 : 65536);
        else if ((type === 3 || type === 5) && count === 4 && address === 0) continue;
        else throw new Error('Unsupported Intel HEX record.');
    }
    segments.sort((a, b) => a.address - b.address);
    if (!eof || !segments.length) throw new Error('Missing Intel HEX data or EOF.');
    const merged: Segment[] = [];
    for (const segment of segments) {
        const previous = merged.at(-1);
        if (previous && segment.address < previous.address + previous.data.length)
            throw new Error('Overlapping HEX data.');
        if (previous && segment.address === previous.address + previous.data.length) {
            const data = new Uint8Array(previous.data.length + segment.data.length);
            data.set(previous.data);
            data.set(segment.data, previous.data.length);
            previous.data = data;
        } else merged.push(segment);
    }
    // EZ-DEV54 reserves its factory identity at 0x165000. Never accept UICR, Settings or factory writes.
    for (const s of merged)
        if (s.address % 4 || s.data.length % 4 || s.address + s.data.length > 0x165000)
            throw new Error(
                'Host HEX must contain aligned application RRAM only, below the factory page at 0x165000.'
            );
    const vector = merged[0];
    if (vector.address !== 0 || vector.data.length < 8)
        throw new Error('A complete initial host image must contain the vector table at zero.');
    const view = new DataView(vector.data.buffer, vector.data.byteOffset, vector.data.byteLength);
    const stack = view.getUint32(0, true),
        reset = view.getUint32(4, true);
    if (
        stack < 0x20000000 ||
        stack > 0x20040000 ||
        stack % 8 ||
        !(reset & 1) ||
        !merged.some((s) => reset - 1 >= s.address && reset - 1 < s.address + s.data.length)
    )
        throw new Error('Invalid Cortex-M33 vector table.');
    return merged;
}

export async function loadArtifacts(
    release: FirmwareRelease,
    urls: Record<string, string>,
    signal: AbortSignal
): Promise<LoadedArtifact[]> {
    const result: LoadedArtifact[] = [];
    for (const artifact of release.manifest.artifacts.filter((a) =>
        [
            'host',
            'factory-image',
            'bootloader',
            'partition-table',
            'application',
            'ota-data'
        ].includes(a.role)
    )) {
        if (!urls[artifact.fileId]) throw new Error('Missing private firmware download.');
        const response = await fetch(urls[artifact.fileId], {
            signal,
            credentials: 'omit',
            redirect: 'error',
            cache: 'no-store'
        });
        if (!response.ok) throw new Error(`Firmware download failed (${response.status}).`);
        const data = await response.arrayBuffer();
        if (
            data.byteLength !== artifact.size ||
            (await digest(data)) !== artifact.sha256.toLowerCase()
        )
            throw new Error('Firmware integrity check failed.');
        if (artifact.role === 'factory-image') {
            const segments = release.manifest.flashSegments;
            if (!segments || segments.length !== 4)
                throw new Error('Missing generated IDF segment map.');
            const roles = new Set<string>();
            let end = 0;
            for (const part of segments) {
                if (
                    !['bootloader', 'partition-table', 'application', 'ota-data'].includes(
                        part.role
                    ) ||
                    roles.has(part.role) ||
                    !Number.isSafeInteger(part.offset) ||
                    part.offset % 4096 ||
                    part.offset < end ||
                    part.size <= 0 ||
                    part.offset + part.size > data.byteLength
                )
                    throw new Error('Invalid merged image segment map.');
                const bytes = data.slice(part.offset, part.offset + part.size);
                if ((await digest(bytes)) !== part.sha256.toLowerCase())
                    throw new Error('Merged image segment integrity check failed.');
                roles.add(part.role);
                end = part.offset + part.size;
                result.push({ artifact: { ...artifact, ...part }, data: new Uint8Array(bytes) });
            }
        } else result.push({ artifact, data: new Uint8Array(data) });
    }
    if (!result.length) throw new Error('Release has no first-flash artifacts.');
    if (release.target === 'ez-dev54')
        parseHostHex(new TextDecoder('utf-8', { fatal: true }).decode(result[0].data));
    return result;
}

export interface Cortex {
    connect(): Promise<void>;
    readMem32(address: number): Promise<number>;
    writeMem32(address: number, value: number): Promise<void>;
    enableDebug(): Promise<void>;
    halt(): Promise<void>;
    softReset(): Promise<void>;
    resume(): Promise<void>;
    transferSequence(commands: unknown[]): Promise<unknown>;
    writeAPCommand(address: number, value: number): unknown;
    proxy: {
        transferBlock(
            port: number,
            register: number,
            value: Uint32Array | number
        ): Promise<Uint32Array>;
    };
}
async function ready(core: Cortex) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) if ((await core.readMem32(0x5004b400)) === 1) return;
    throw new Error('RRAMC ready timeout.');
}
/** DAPLink docs/index.html algorithm, restricted to this board and with mandatory readback/cleanup. */
export async function flashNrf(
    core: Cortex,
    segments: Segment[],
    signal: AbortSignal,
    progress: (percent: number) => void
) {
    signal.throwIfAborted();
    // Nordic FICR.INFO.PART identifies nRF54L15 as 0x00054B15. Check before halt or any write.
    if ((await core.readMem32(0x00ffc31c)) !== 0x00054b15)
        throw new Error('Connected target is not nRF54L15.');
    await core.enableDebug();
    await core.halt();
    const total = segments.reduce((sum, s) => sum + s.data.length, 0);
    let processed = 0;
    try {
        await core.writeMem32(0x5004b500, 1);
        await ready(core);
        for (const segment of segments) {
            const words = new Uint32Array(
                segment.data.buffer.slice(
                    segment.data.byteOffset,
                    segment.data.byteOffset + segment.data.byteLength
                )
            );
            for (let offset = 0; offset < words.length; ) {
                signal.throwIfAborted();
                const address = segment.address + offset * 4;
                const count = Math.min(14, (0x400 - (address & 0x3ff)) / 4, words.length - offset);
                await core.transferSequence([
                    core.writeAPCommand(0, 0x23000052),
                    core.writeAPCommand(4, address)
                ]);
                await core.proxy.transferBlock(1, 12, words.subarray(offset, offset + count));
                await ready(core);
                offset += count;
                processed += count * 4;
                progress((processed / (total * 2)) * 100);
            }
        }
    } finally {
        // A cancelled or failed image stays halted. Restore write protection; never resume partial firmware.
        await core.writeMem32(0x5004b500, 0);
        await ready(core);
    }
    for (const segment of segments) {
        for (let offset = 0; offset < segment.data.length; ) {
            signal.throwIfAborted();
            const address = segment.address + offset;
            const count = Math.min(
                14,
                (0x400 - (address & 0x3ff)) / 4,
                (segment.data.length - offset) / 4
            );
            await core.transferSequence([
                core.writeAPCommand(0, 0x23000052),
                core.writeAPCommand(4, address)
            ]);
            const read = await core.proxy.transferBlock(1, 12, count);
            const bytes = new Uint8Array(read.buffer, read.byteOffset, count * 4);
            for (let i = 0; i < bytes.length; i++)
                if (bytes[i] !== segment.data[offset + i])
                    throw new Error(`Readback mismatch at 0x${(address + i).toString(16)}.`);
            offset += count * 4;
            processed += count * 4;
            progress((processed / (total * 2)) * 100);
        }
    }
    signal.throwIfAborted();
    await core.softReset();
    await core.resume();
}

export async function flashEsp(
    loader: import('esptool-js').ESPLoader,
    release: FirmwareRelease,
    loaded: LoadedArtifact[],
    signal: AbortSignal,
    progress: (percent: number) => void,
    status: (text: string) => void = () => {},
    generateFactory?: (hardwareMac: string) => Promise<FactoryPage>
) {
    const required = ['bootloader', 'partition-table', 'application', 'ota-data'];
    if (
        release.target !== 'ez-dev01' ||
        release.manifest.chip !== 'esp32s3' ||
        required.some((r) => loaded.filter((a) => a.artifact.role === r).length !== 1)
    )
        throw new Error('A complete ESP32-S3 factory bundle is required.');
    signal.throwIfAborted();
    await loader.main();
    if (loader.chip.CHIP_NAME !== 'ESP32-S3') throw new Error('Connected chip is not ESP32-S3.');
    const flashSize = release.manifest.flashSettings?.flash_size || '';
    const detected = (await loader.detectFlashSize()) || '';
    if (
        !['8MB', '16MB'].includes(flashSize) ||
        !['8MB', '16MB'].includes(detected) ||
        Number.parseInt(detected) < Number.parseInt(flashSize)
    )
        throw new Error('Connected flash is smaller than the release profile.');
    const security = await loader.getSecurityInfo();
    if (
        security.parsedFlags.SECURE_BOOT_EN ||
        security.parsedFlags.SECURE_DOWNLOAD_ENABLE ||
        security.flashCryptCnt
    )
        throw new Error('Secure Boot or flash encryption requires the manufacturing programmer.');
    if (generateFactory) {
        signal.throwIfAborted();
        loaded = await attachEspFactory(loaded, await generateFactory(await loader.chip.readMac(loader)));
    }
    const factory = loaded.filter(item => item.artifact.role === 'factory-data');
    if (factory.length > 1 || (factory.length === 1 && (factory[0].data.length !== 4096 || factory[0].artifact.offset !== espFactoryAddress(loaded))))
        throw new Error('Factory data must match the verified partition table.');
    const ranges = loaded
        .map((item) => ({
            start: item.artifact.offset ?? NaN,
            end: (item.artifact.offset ?? NaN) + item.data.length
        }))
        .sort((a, b) => a.start - b.start);
    if (
        ranges.some(
            (range, index) =>
                !Number.isSafeInteger(range.start) ||
                range.start < 0 ||
                range.start % 4096 ||
                range.end <= range.start ||
                range.end > Number.parseInt(flashSize) * 1024 * 1024 ||
                (index > 0 && range.start < ranges[index - 1].end)
        )
    )
        throw new Error('Flash segments overlap or exceed the release profile.');
    signal.throwIfAborted();
    // Never rewrite the producer bootloader header. Preserve IDF image settings and read back exact bytes.
    const totalBytes = loaded.reduce((sum, item) => sum + item.data.length, 0);
    status('Writing firmware…');
    await loader.writeFlash({
        fileArray: loaded.map((a) => ({ data: a.data, address: a.artifact.offset! })),
        flashMode: 'keep',
        flashFreq: 'keep',
        flashSize: 'keep',
        eraseAll: false,
        compress: true,
        reportProgress: (index, written, total) => {
            signal.throwIfAborted();
            progress(((index + written / total) / loaded.length) * 50);
        }
    });
    // The SDK prints "Leaving..." before readback starts; replace it immediately.
    loader.FLASH_READ_TIMEOUT = 15000;
    let verifiedBytes = 0;
    for (const item of loaded) {
        signal.throwIfAborted();
        const label = item.artifact.role;
        status(`Verifying ${label}: 0 / ${item.data.length} bytes`);
        const read = await loader.readFlash(
            item.artifact.offset!,
            item.data.length,
            (_packet, received) => {
                signal.throwIfAborted();
                progress(50 + ((verifiedBytes + received) / totalBytes) * 50);
                status(`Verifying ${label}: ${received} / ${item.data.length} bytes`);
            }
        );
        if (
            (await digest(
                read.buffer.slice(read.byteOffset, read.byteOffset + read.byteLength) as ArrayBuffer
            )) !== item.artifact.sha256.toLowerCase()
        )
            throw new Error('ESP32 flash readback does not match the published artifact.');
        verifiedBytes += item.data.length;
        progress(50 + (verifiedBytes / totalBytes) * 50);
    }
    status('All firmware bytes verified. Restarting device…');
    signal.throwIfAborted();
    try {
        await loader.after('hard_reset');
    } catch (error) {
        throw new Error(
            `Firmware readback verified, but automatic restart failed: ${error instanceof Error ? error.message : String(error)}`
        );
    }
}

/** Espressif esptool HardReset: assert EN through RTS, then release it. */
export async function resetEspTransport(
    transport: { setRTS(state: boolean): Promise<void> },
    usesUsbOtg = false
) {
    try {
        await transport.setRTS(true);
        await new Promise((resolve) => setTimeout(resolve, usesUsbOtg ? 200 : 100));
    } finally {
        await transport.setRTS(false);
    }
    if (usesUsbOtg) await new Promise((resolve) => setTimeout(resolve, 200));
}

/** A stuck browser stream lock must not leave the UI permanently busy. */
export async function closeFlashConnection(
    disconnect: () => Promise<void>,
    timeoutMs = 5000
): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout>;
    try {
        return await Promise.race([
            Promise.resolve()
                .then(disconnect)
                .then(
                    () => true,
                    () => false
                ),
            new Promise<boolean>((resolve) => {
                timer = setTimeout(() => resolve(false), timeoutMs);
            })
        ]);
    } finally {
        clearTimeout(timer!);
    }
}
