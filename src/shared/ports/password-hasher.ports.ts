/** Password operations used by authentication and account management. */
export interface PasswordHasher {
  hash(password: string): Promise<string>;
  compare(password: string, hash: string | undefined): Promise<boolean>;
}
