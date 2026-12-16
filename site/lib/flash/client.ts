import { Account, Client, Functions } from 'appwrite';
import type { FirmwareRelease } from './firmwares';
import { parseFirmwareCatalog, validateDownloads } from './catalog';
const endpoint = process.env.NEXT_PUBLIC_APPWRITE_ENDPOINT!;
const project = process.env.NEXT_PUBLIC_APPWRITE_PROJECT_ID!;
const client = new Client().setEndpoint(endpoint).setProject(project);
export const flashAccount = new Account(client);
const functions = new Functions(client);
async function execute(body: object, signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted();
  const execution = await functions.createExecution({ functionId: process.env.NEXT_PUBLIC_FIRMWARE_FUNCTION_ID || 'offgrid-tracker', body: JSON.stringify(body), async: false });
  signal.throwIfAborted();
  const payload = JSON.parse(execution.responseBody);
  if (execution.responseStatusCode !== 200) throw new Error(payload.error || 'Firmware request failed.');
  return payload;
}
export async function fetchCatalog(signal: AbortSignal) {
  return parseFirmwareCatalog(await execute({ action: 'firmware.list' }, signal));
}
export async function firmwareDownloads(release: FirmwareRelease, signal: AbortSignal) {
  return validateDownloads(await execute({ action: 'firmware.downloads', firmwareId: release.$id }, signal), release, endpoint, project);
}

export async function enroll(serial:string,firmwareId:string,signal:AbortSignal) {
  const hex=(data:Uint8Array)=>Array.from(data,x=>x.toString(16).padStart(2,'0')).join('');
  const nonce=hex(crypto.getRandomValues(new Uint8Array(32)));
  const digest=hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(nonce))));
  const result=await execute({action:'firmware.enroll',serial,firmwareId,digest},signal) as Record<string,unknown>;
  if(result.project!==project || result.serial!==serial || typeof result.deviceId!=='string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,35}$/.test(result.deviceId)) throw Error('Enrollment identity mismatch.');
  return ['edgez','v1',project,result.deviceId,nonce].join(':');
}
