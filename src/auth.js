import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import jwt from 'jsonwebtoken';
import { config } from './config.js';
import { AppError, forbidden } from './errors.js';

const derive = promisify(scrypt);

export const signToken = (user) =>
  jwt.sign({ sub: user.id, role: user.role }, config.jwtSecret, { expiresIn: '7d' });

export const verifyToken = (token) => {
  try {
    return jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
  } catch {
    return null;
  }
};

export const bearer = (req) => req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1];

/** preHandler factory: requireRole('rider', 'admin') */
export const requireRole = (...roles) => async (req) => {
  const user = verifyToken(bearer(req) ?? '');
  if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Missing or invalid token');
  if (roles.length && !roles.includes(user.role)) throw forbidden(`Requires role: ${roles.join(' or ')}`);
  req.user = user;
};

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await derive(password, salt, 32);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

export async function checkPassword(password, stored) {
  const [salt, hash] = (stored ?? '').split(':');
  if (!hash) return false;
  const candidate = await derive(password, Buffer.from(salt, 'hex'), 32);
  return timingSafeEqual(candidate, Buffer.from(hash, 'hex'));
}
