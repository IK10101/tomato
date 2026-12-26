// Registration/login, the admin seed, and the test-only actor factory.
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { one, query } from '../db.js';
import { checkPassword, hashPassword, signToken } from '../auth.js';
import { AppError, conflict } from '../errors.js';

export async function seedAdmin() {
  if (!config.adminEmail || !config.adminPassword) return;
  await query(
    `INSERT INTO users (id, role, email, password_hash, name) VALUES ($1,'admin',$2,$3,'Admin')
     ON CONFLICT (email) DO NOTHING`,
    [randomUUID(), config.adminEmail.toLowerCase(), await hashPassword(config.adminPassword)],
  );
}

const coord = {
  lat: { type: 'number', minimum: -85, maximum: 85 },
  lng: { type: 'number', minimum: -180, maximum: 180 },
};
const credentials = {
  email: { type: 'string', format: 'email', maxLength: 200 },
  password: { type: 'string', minLength: 8, maxLength: 200 },
};

export default async function accountRoutes(app) {
  app.post('/api/auth/register', {
    schema: {
      tags: ['auth'],
      body: {
        type: 'object',
        required: ['email', 'password', 'role'],
        properties: {
          ...credentials,
          ...coord,
          role: { type: 'string', enum: ['customer', 'restaurant', 'rider'] },
          name: { type: 'string', maxLength: 100 },
          capacity: { type: 'integer', minimum: 1, maximum: 10 },
        },
      },
    },
  }, async (req, reply) => {
    const b = req.body;
    const user = await one(
      `INSERT INTO users (id, role, email, password_hash, name, lat, lng, capacity)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (email) DO NOTHING RETURNING id, role`,
      [randomUUID(), b.role, b.email.toLowerCase(), await hashPassword(b.password), b.name ?? null,
        b.lat ?? null, b.lng ?? null, b.capacity ?? 2],
    );
    if (!user) throw conflict('EMAIL_TAKEN', 'That email is already registered');
    reply.code(201);
    return { id: user.id, role: user.role, token: signToken(user) };
  });

  app.post('/api/auth/login', {
    schema: { tags: ['auth'], body: { type: 'object', required: ['email', 'password'], properties: credentials } },
  }, async (req) => {
    const user = await one('SELECT id, role, password_hash FROM users WHERE email=$1', [req.body.email.toLowerCase()]);
    if (!user || !(await checkPassword(req.body.password, user.password_hash))) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Wrong email or password');
    }
    return { id: user.id, role: user.role, token: signToken(user) };
  });

  if (!config.enableEval) return;
  const count = { type: 'integer', minimum: 0, maximum: 1000, default: 0 };
  app.post('/api/eval/actors', {
    config: { rateLimit: false },
    schema: {
      tags: ['eval'],
      body: {
        type: 'object',
        required: ['near'],
        properties: {
          riders: count,
          restaurants: count,
          customers: count,
          near: { type: 'object', required: ['lat', 'lng'], properties: coord },
          rider_capacity: { type: 'integer', minimum: 1, maximum: 10, default: 2 },
        },
      },
    },
  }, async (req, reply) => {
    const { near, rider_capacity: capacity } = req.body;
    const make = async (role, n) => {
      const users = Array.from({ length: n }, () => ({ id: randomUUID(), role }));
      const jitter = () => (Math.random() - 0.5) * 0.01; // within ~600 m
      await query(
        `INSERT INTO users (id, role, lat, lng, capacity)
         SELECT id, $2, lat, lng, $5 FROM unnest($1::uuid[], $3::float8[], $4::float8[]) AS t(id, lat, lng)`,
        [users.map((u) => u.id), role, users.map(() => near.lat + jitter()), users.map(() => near.lng + jitter()), capacity],
      );
      return users.map((u) => ({ id: u.id, token: signToken(u), ...(role === 'rider' && { capacity }) }));
    };
    reply.code(201);
    return {
      riders: await make('rider', req.body.riders),
      restaurants: await make('restaurant', req.body.restaurants),
      customers: await make('customer', req.body.customers),
    };
  });
}
