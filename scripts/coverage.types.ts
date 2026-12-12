export type MetricId = 'lines' | 'branches' | 'functions';
export type CoverageStatus = 'perfect' | 'passed' | 'failed' | 'unknown';

export interface MetricSummary {
  covered: number;
  total: number;
  percent: number | null;
}

export type MetricsById = Record<MetricId, MetricSummary>;
export type GatesById = Record<MetricId, boolean | null>;
export type ThresholdsById = Record<MetricId, number>;

export interface CoverageRecord {
  file: string | null;
  summary: Map<string, number>;
  uncoveredLines: Set<number>;
  uncoveredBranches: Set<number>;
}

export interface FileCoverageSummary {
  file: string;
  metrics: MetricsById;
  minimum: number | null;
  status: CoverageStatus;
  uncoveredLines: string;
  uncoveredBranches: string;
}

export interface CoverageSummaryCounts {
  files: number;
  perfect: number;
  passed: number;
  failed: number;
  unknown: number;
}

export interface CoverageReport {
  rows: FileCoverageSummary[];
  totals: MetricsById;
  gates: GatesById;
  thresholds: ThresholdsById;
  summary: CoverageSummaryCounts;
  passed: boolean;
}

export interface AnalyzeCoverageOptions {
  projectRoot?: string;
  thresholds?: ThresholdsById;
}
