import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';
import { addEvent, tx } from '../db.js';
import { AppError, notFound } from '../errors.js';
import { publish } from '../events.js';

export function verifySignature(header, rawBody, now = Date.now() / 1000) {
  const match = /^t=(\d+),v1=([a-f0-9]{64})$/i.exec(header ?? '');
  const reject = (message) => new AppError(401, 'INVALID_SIGNATURE', message);
  if (!match) throw reject('Missing or malformed X-Signature header');
  const [, t, signature] = match;
  const expected = createHmac('sha256', config.webhookSecret).update(`${t}.`).update(rawBody).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) throw reject('Signature mismatch');
  if (Math.abs(now - Number(t)) > config.webhookToleranceSec) throw reject('Signature timestamp is too old');
}

export default async function paymentRoutes(app) {
  // keep the exact bytes: the signature is over the raw body
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => done(null, body));

  app.post('/api/payments/webhook', {
    config: { rateLimit: false },
    schema: { tags: ['payments'], description: 'Signed with X-Signature: t=<unix>,v1=<hmac>' },
  }, async (req) => {
    const raw = req.body ?? Buffer.alloc(0);
    verifySignature(req.headers['x-signature'], raw);
    let event;
    try {
      event = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new AppError(400, 'VALIDATION_ERROR', 'Body is not valid JSON');
    }
    const { id, type, data } = event ?? {};
    if (typeof id !== 'string' || !id || typeof type !== 'string') {
      throw new AppError(400, 'VALIDATION_ERROR', 'id and type are required');
    }
    if (type !== 'payment.succeeded') return { received: true, ignored: true };
    if (!/^[0-9a-f-]{36}$/i.test(data?.order_id ?? '') || typeof data?.amount !== 'number') {
      throw new AppError(400, 'VALIDATION_ERROR', 'data.order_id and data.amount are required');
    }

    const result = await tx(async (c) => {
      const order = (await c.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [data.order_id])).rows[0];
      if (!order) throw notFound('Order');
      const fresh = await c.query(
        'INSERT INTO payment_events (id, order_id) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING',
        [id, order.id],
      );
      if (!fresh.rowCount) return { duplicate: true };
      if (Math.abs(data.amount - Number(order.total)) > 0.001) {
        // throwing rolls back the event insert too
        throw new AppError(422, 'AMOUNT_MISMATCH', 'Amount does not match the order total');
      }
      if (order.payment_status !== 'PENDING') return { duplicate: true };
      const next = order.status === 'CANCELLED' ? 'REFUND_REQUIRED' : 'PAID';
      await c.query('UPDATE orders SET payment_status=$1, updated_at=now() WHERE id=$2', [next, order.id]);
      await addEvent(c, order.id, 'PAYMENT_SUCCEEDED', { event_id: id });
      return { duplicate: false, order };
    });

    if (result.order) {
      await publish(`order:${result.order.id}`, { type: 'status', order_id: result.order.id });
    }
    return { received: true, duplicate: result.duplicate };
  });
}
