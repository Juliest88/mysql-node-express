import HttpException from '../utils/HttpException.utils.js';

export function createAuth({ repository, tokens }) {
  return (...roles) => async (req, res, next) => {
    const match = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '');
    if (!match) throw new HttpException(401, 'Authentication required');
    let payload;
    try { payload = tokens.verify(match[1]); } catch { throw new HttpException(401, 'Invalid token'); }
    const id = Number(payload?.user_id ?? payload?.id);
    if (!Number.isSafeInteger(id) || id < 1) throw new HttpException(401, 'Invalid token');
    const user = await repository.findById(id);
    if (!user) throw new HttpException(401, 'Authentication required');
    if (roles.length && !roles.includes(user.role)) throw new HttpException(403, 'Forbidden');
    req.currentUser = user;
    next();
  };
}
