import type { ThresholdsById } from './coverage.types.ts';

export const QUALITY_THRESHOLDS: Readonly<ThresholdsById> = Object.freeze({
  lines: 100,
  branches: 100,
  functions: 100,
});
