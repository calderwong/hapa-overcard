export const OVERCARD_IPC_CHANNELS = {
  command: 'hapa-overcard:command',
  snapshot: 'hapa-overcard:snapshot',
  subscribe: 'hapa-overcard:subscribe',
  health: 'hapa-overcard:health',
} as const;

export interface ElectronIpcRendererLike {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  on(channel: string, listener: (...args: unknown[]) => void): unknown;
  removeListener(channel: string, listener: (...args: unknown[]) => void): unknown;
}

export function assertAllowedOvercardChannel(channel: string): asserts channel is typeof OVERCARD_IPC_CHANNELS[keyof typeof OVERCARD_IPC_CHANNELS] {
  if (!Object.values(OVERCARD_IPC_CHANNELS).includes(channel as never)) {
    throw new Error(`Unsupported Overcard IPC channel: ${channel}`);
  }
}
