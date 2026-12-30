export function cancelBody(response: Response): void;
export function readAdminPhoto(response: Response, timeoutMs?: number): Promise<{
  type: string;
  bytes: Uint8Array<ArrayBuffer>;
}>;
