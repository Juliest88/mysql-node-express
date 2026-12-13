export type JwtAlgorithm = 'HS256' | 'HS384' | 'HS512';

export type NodeEnv = 'development' | 'test' | 'production';

export type DatabasePurpose = 'runtime' | 'migration';

export type ReadFileFn = (path: string, encoding: 'utf8') => string;

export type LoadConfigOptions = {
  readFile?: ReadFileFn;
};

export interface EnvReader {
  hasNonEmptyRawValue: (key: string) => boolean;
  optional: (key: string) => string | undefined;
  string: (key: string, fallback?: string) => string;
  secret: (key: string, fallback?: string) => string;
  integer: (key: string, fallback: number, min: number, max: number) => number;
  enumValue: <T extends string>(key: string, fallback: T, allowed: ReadonlySet<T>) => T;
  list: (key: string) => string[];
}
