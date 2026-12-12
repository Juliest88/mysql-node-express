import type {
  CreateUserInput,
  LoginInput,
  PublicUser,
  UpdateUserInput,
  UserCredentialsRecord,
} from '../models/user.types.ts';
import type {
  LoginResult,
  RegistrationResult,
  UserChanges,
  UserId,
  UserPage,
} from './user.types.ts';

export interface UserRepository {
  list: (options: UserPage) => Promise<PublicUser[]>;
  findById: (id: UserId) => Promise<PublicUser | null>;
  findByUsername: (username: string) => Promise<PublicUser | null>;
  findCredentials: (email: string) => Promise<UserCredentialsRecord | null>;
  create: (user: CreateUserInput) => Promise<number>;
  update: (id: UserId, updates: UpdateUserInput) => Promise<boolean>;
  delete: (id: UserId) => Promise<boolean>;
}

export interface AuthMetrics {
  registered: () => void;
  loginSucceeded: () => void;
  loginRejected: () => void;
}

export interface UserUseCases {
  list(options: UserPage): Promise<PublicUser[]>;
  byId(id: UserId): Promise<PublicUser>;
  byUsername(username: string): Promise<PublicUser>;
  register(input: CreateUserInput): Promise<RegistrationResult>;
  update(id: UserId, changes: UserChanges): Promise<PublicUser>;
  remove(id: UserId): Promise<void>;
  login(input: LoginInput): Promise<LoginResult>;
}
