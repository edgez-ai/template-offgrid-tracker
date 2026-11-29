import assert from 'node:assert/strict';
import { test } from 'node:test';
import { webcrypto } from 'node:crypto';
import { parseFirmwareCatalog, validateDownloads } from './catalog';
import { closeFlashConnection, flashEsp, flashNrf, loadArtifacts, parseHostHex, resetEspTransport, type Cortex } from './firmware-flash';
import { digest, type FirmwareRelease, type ArtifactRole } from './firmwares';
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const artifact = { role: 'host', fileId: 'host', size: 32, sha256: 'a'.repeat(64) };
const release = { $id: 'nrf-1', target: 'ez-dev54', variant: 'xiao-nrf54l15', version: '1', notes: 'test', publishedAt: '2026-11-29T00:00:00Z', manifest: { chip: 'nrf54l15', artifacts: [artifact] }, downloads: { host: 'https://api.github.com/repos/edgez-ai/device-firmware/releases/assets/1' } };
test('private catalog selects only target-compatible complete factory images', () => {
  assert.equal(parseFirmwareCatalog({ firmwares: [release] }).length, 1);
  assert.throws(() => parseFirmwareCatalog({ firmwares: [release, release] }));
  assert.deepEqual(parseFirmwareCatalog({ firmwares: [{ ...release, target: 'iwrl6432' }] }), []);
  assert.equal(parseFirmwareCatalog({ firmwares: [{ ...release, manifest: { artifacts: [artifact] } }] }).length, 1);
  const base = 'https://appwrite.edgez.ai/v1';
  const good = { urls: { host: base + '/devices/firmware-download/cap?project=tracker&secret=opaque' } };
  assert.equal(validateDownloads(good, release as FirmwareRelease, base, 'tracker').host, good.urls.host);
  for (const url of ['https://evil.test/v1/devices/firmware-download/x?project=tracker&secret=x', base + '/devices/firmware-download/x?project=other&secret=x', base + '/devices/firmware-download/x?project=tracker'])
    assert.throws(() => validateDownloads({ urls: { host: url } }, release as FirmwareRelease, base, 'tracker'));
});
test('a modified private artifact fails before programming', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(new Uint8Array(32));
  try { await assert.rejects(loadArtifacts(release as FirmwareRelease, release.downloads, new AbortController().signal), /integrity/); }
  finally { globalThis.fetch = original; }
});
function hex(address: number, type: number, data: number[]) {
  const b = [data.length, address >> 8, address & 255, type, ...data]; b.push(-b.reduce((a,b) => a+b,0)&255);
  return ':' + b.map(b => b.toString(16).padStart(2,'0')).join('');
}
test('HEX parser rejects factory/UICR writes and invalid vectors/checksums', () => {
  const eof = hex(0,1,[]);
  assert.throws(() => parseHostHex(':00000001FE'), /checksum/);
  assert.throws(() => parseHostHex([hex(0,4,[0,0x16]),hex(0x5000,0,[1,2,3,4]),eof].join('\n')), /factory/);
  assert.throws(() => parseHostHex([hex(4,0,[1,2,3,4]),eof].join('\n')), /vector/);
});
class Core implements Cortex {
  memory = new Uint8Array(4096); address = 0; part = 0x54b15; reset = false; corrupt = false; halted = false; locked = true;
  transfers: [number,number][] = [];
  async connect() {} async enableDebug() {} async halt() { this.halted=true; }
  async softReset() { this.reset=true; } async resume() { this.halted=false; }
  async readMem32(a: number) { return a === 0xffc31c ? this.part : 1; }
  async writeMem32(_a: number, value: number) { this.locked = value === 0; }
  writeAPCommand(a:number,v:number) { return {a,v}; }
  async transferSequence(commands: unknown[]) { this.address = (commands[1] as {v:number}).v; }
  proxy = { transferBlock: async (_p:number,_r:number,value:Uint32Array|number) => {
    const count=typeof value==='number'?value:value.length; this.transfers.push([this.address,count]);
    if(typeof value!=='number') { this.memory.set(new Uint8Array(value.buffer,value.byteOffset,value.byteLength),this.address); return new Uint32Array(); }
    const bytes=this.memory.slice(this.address,this.address+count*4); if(this.corrupt)bytes[0]^=1; return new Uint32Array(bytes.buffer);
  } };
}
test('DAPLink handles 1KB boundaries and 14-word packets, verifies before reset', async () => {
  const core=new Core(); await flashNrf(core,[{address:1008,data:new Uint8Array(128).fill(55)}],new AbortController().signal,()=>{});
  for(const [address,count] of core.transfers) { assert.ok(count<=14); assert.ok((address&1023)+count*4<=1024); }
  assert.ok(core.reset && core.locked && !core.halted);
  const wrong=new Core(); wrong.part=0x54b10;
  await assert.rejects(flashNrf(wrong,[],new AbortController().signal,()=>{}),/not nRF54L15/); assert.equal(wrong.halted,false);
  const corrupt=new Core(); corrupt.corrupt=true;
  await assert.rejects(flashNrf(corrupt,[{address:0,data:new Uint8Array(16)}],new AbortController().signal,()=>{}),/mismatch/);
  assert.ok(corrupt.halted && corrupt.locked && !corrupt.reset);
});
test('ESP32 readback reports bytes and refuses reset on corrupted data', async () => {
  const data=new Uint8Array([1,2,3,4]); const sha=await digest(data.buffer);
  const loaded=['bootloader','partition-table','application','ota-data'].map((role,i)=>({artifact:{role:role as ArtifactRole,fileId:`f${i}`,offset:i*4096,size:4,sha256:sha},data}));
  const release={target:'ez-dev01',manifest:{chip:'esp32s3',flashSettings:{flash_size:'8MB'},artifacts:loaded.map(x=>x.artifact)}} as FirmwareRelease;
  let reset=false,corrupt=false; const messages:string[]=[];
  const loader={ main:async()=>{},chip:{CHIP_NAME:'ESP32-S3'},detectFlashSize:async()=>'8MB',getSecurityInfo:async()=>({parsedFlags:{},flashCryptCnt:0}),writeFlash:async(options:{eraseAll:boolean})=>assert.equal(options.eraseAll,false),readFlash:async(_a:number,_n:number,packet:(_p:Uint8Array,n:number)=>void)=>{packet(data,2);return corrupt?new Uint8Array(4):data;},after:async()=>{reset=true;} };
  await flashEsp(loader as unknown as import('esptool-js').ESPLoader,release,loaded,new AbortController().signal,()=>{},m=>messages.push(m));
  assert.ok(messages.includes('Verifying application: 2 / 4 bytes')); assert.ok(reset);
  corrupt=true;reset=false;
  await assert.rejects(flashEsp(loader as unknown as import('esptool-js').ESPLoader,release,loaded,new AbortController().signal,()=>{}),/readback/);assert.equal(reset,false);
});
test('reset pulses RTS and stream cleanup is bounded',async()=>{
  const signals:boolean[]=[];await resetEspTransport({setRTS:async state=>{signals.push(state);}});assert.deepEqual(signals,[true,false]);
  assert.equal(await closeFlashConnection(()=>new Promise(()=>{}),5),false);
  assert.equal(await closeFlashConnection(async()=>{}),true);
});

test('a raw OTA image cannot be used as an ESP32 first-flash bundle', () => {
  assert.deepEqual(parseFirmwareCatalog({ firmwares: [{ ...release, target: 'ez-dev01', manifest: { chip: 'esp32s3', flashSettings: { flash_size: '8MB' }, artifacts: [{ ...artifact, role: 'application-ota' }] } }] }), []);
});
