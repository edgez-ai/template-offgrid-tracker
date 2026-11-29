export interface HidDevice extends EventTarget {
    opened: boolean;
    open(): Promise<void>;
    close(): Promise<void>;
    sendReport(reportId: number, data: Uint8Array): Promise<void>;
    collections: {
        outputReports?: {
            reportId: number;
            items?: { reportSize: number; reportCount: number }[];
        }[];
    }[];
}
// CMSIS-DAP v1 HID framing from daplink_debugger2/docs/index.html.
export class DapHid {
    packetSize = 64;
    private queue: DataView[] = [];
    private pending?: {
        resolve: (data: DataView) => void;
        reject: (error: Error) => void;
        timer: ReturnType<typeof setTimeout>;
    };
    constructor(private device: HidDevice) {}
    private receive = (event: Event) => {
        if (this.pending) {
            clearTimeout(this.pending.timer);
            this.pending.resolve((event as Event & { data: DataView }).data);
            this.pending = undefined;
        } else if (this.queue.length < 16)
            this.queue.push((event as Event & { data: DataView }).data);
    };
    async open() {
        this.device.addEventListener('inputreport', this.receive);
        if (!this.device.opened) await this.device.open();
    }
    async close() {
        if (this.pending) {
            clearTimeout(this.pending.timer);
            this.pending.reject(new Error('Probe disconnected.'));
            this.pending = undefined;
        }
        this.queue = [];
        this.device.removeEventListener('inputreport', this.receive);
        if (this.device.opened) await this.device.close();
    }
    async read() {
        if (this.queue.length) return this.queue.shift();
        return new Promise<DataView>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending = undefined;
                reject(new Error('CMSIS-DAP HID read timeout.'));
            }, 5000);
            this.pending = { resolve, reject, timer };
        });
    }
    async write(data: ArrayBuffer | ArrayBufferView) {
        const bytes = ArrayBuffer.isView(data)
            ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
            : new Uint8Array(data);
        if (bytes.length > 64) throw new Error('CMSIS-DAP v1 packet exceeds 64 bytes.');
        const packet = new Uint8Array(64);
        packet.set(bytes);
        const report = this.device.collections
            .flatMap((c) => c.outputReports || [])
            .find((r) => r.items?.some((i) => i.reportSize * i.reportCount === 512));
        await this.device.sendReport(report?.reportId || 0, packet);
    }
}
