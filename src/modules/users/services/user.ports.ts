import type {
  ChangePasswordInput,
  CreateUserInput,
  PublicUser,
  UpdateProfileInput,
  UpdateUserInput,
} from '../models/user.types.ts';
import type { PasswordSnapshot, UserChanges, UserId, UserPage } from './user.types.ts';

export interface UserRepository {
  list: (options: UserPage) => Promise<PublicUser[]>;
  findById: (id: UserId) => Promise<PublicUser | null>;
  findByUsername: (username: string) => Promise<PublicUser | null>;
  create: (user: CreateUserInput) => Promise<number>;
  update: (id: UserId, updates: UpdateUserInput) => Promise<boolean>;
  findPasswordById: (id: UserId) => Promise<PasswordSnapshot | null>;
  replacePassword: (id: UserId, version: number, hash: string) => Promise<boolean>;
  delete: (id: UserId) => Promise<boolean>;
}

export interface UserUseCases {
  list(options: UserPage): Promise<PublicUser[]>;
  byId(id: UserId): Promise<PublicUser>;
  byUsername(username: string): Promise<PublicUser>;
  register(input: CreateUserInput): Promise<void>;
  update(id: UserId, changes: UserChanges, actorId?: UserId): Promise<PublicUser>;
  updateProfile(id: UserId, updates: UpdateProfileInput): Promise<PublicUser>;
  changePassword(id: UserId, version: number, input: ChangePasswordInput): Promise<void>;
  remove(id: UserId, actorId?: UserId): Promise<void>;
}
