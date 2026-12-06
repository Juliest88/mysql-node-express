import test from 'node:test';
import assert from 'node:assert/strict';
import { createUserService } from '../src/services/user.service.js';
import { createUserRepository } from '../src/repositories/user.repository.js';
import { createAuth } from '../src/middleware/auth.middleware.js';

const passwords = { hash: async p => `hash:${p}`, compare: async (p, hash) => hash === `hash:${p}` };
const tokens = { sign: id => `token:${id}`, verify: () => ({ user_id: '1' }) };
test('registration hashes password and discards supplied role', async () => {
  let saved;
  const service = createUserService({ repository: { create: async data => { saved = data; } }, passwords, tokens });
  await service.register({ username: 'test', password: 'secret', role: 'Admin', confirm_password: 'secret' });
  assert.equal(saved.password, 'hash:secret');
  assert.equal(saved.role, undefined);
  assert.equal(saved.confirm_password, undefined);
});
test('login never exposes password and signs token', async () => {
  const service = createUserService({ repository: { findCredentials: async () => ({ id: 1, password: 'hash:secret' }) }, passwords, tokens });
  assert.deepEqual(await service.login({ email: 'a', password: 'secret' }), { id: 1, token: 'token:1' });
  await assert.rejects(service.login({ email: 'a', password: 'wrong' }), { status: 401 });
});
test('missing user login has same error', async () => {
  const service = createUserService({ repository: { findCredentials: async () => undefined }, passwords, tokens });
  await assert.rejects(service.login({ email: 'a', password: 'wrong' }), { status: 401, message: 'Invalid credentials' });
});
test('repository binds user input and excludes password from listing', async () => {
  let call;
  const repo = createUserRepository(async (...args) => { call = args; return []; });
  await repo.list({ limit: 10, after: 5 });
  assert.doesNotMatch(call[0], /password|SELECT \*/i);
  assert.deepEqual(call[1], [5, 10]);
  await repo.findByUsername("' OR 1=1");
  assert.deepEqual(call[1], ["' OR 1=1"]);
  await assert.rejects(repo.update(1, { 'role = 1; --': 'Admin' }), TypeError);
});
test('non-admin cannot bypass role check even on own account', async () => {
  const auth = createAuth({ repository: { findById: async () => ({ id: 1, role: 'SuperUser' }) }, tokens });
  await assert.rejects(auth('Admin')({ headers: { authorization: 'Bearer token' }, params: { id: '1' } }, {}, () => assert.fail()), { status: 403 });
});
test('database errors are not mislabeled as invalid credentials', async () => {
  const auth = createAuth({ repository: { findById: async () => { throw new Error('database down'); } }, tokens });
  await assert.rejects(auth()({ headers: { authorization: 'Bearer token' } }, {}, () => assert.fail()), /database down/);
});
test('missing update and delete return 404', async () => {
  const service = createUserService({ repository: { update: async () => ({ affectedRows: 0 }), delete: async () => ({ affectedRows: 0 }) }, passwords, tokens });
  await assert.rejects(service.update(1, { username: 'new' }), { status: 404 });
  await assert.rejects(service.remove(1), { status: 404 });
});
test('registration SQL always assigns SuperUser', async () => {
  let args;
  const repo = createUserRepository(async (...data) => { args = data; });
  await repo.create({ username: 'a', password: 'hash', first_name: 'abc', last_name: 'def', email: 'a@b.com', role: 'Admin' });
  assert.equal(args[1].at(-1), 'SuperUser');
});
