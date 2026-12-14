export interface RedisClient {
  sendCommand: (args: string[]) => Promise<unknown>;
}
