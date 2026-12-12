/** Aggregate authentication and registration event sink. */
export interface AuthMetrics {
  registered: () => void;
  loginSucceeded: () => void;
  loginRejected: () => void;
}
