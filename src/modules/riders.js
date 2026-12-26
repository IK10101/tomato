import { query } from '../db.js';
import { requireRole } from '../auth.js';
import { forbidden } from '../errors.js';
import { acceptOffer } from '../dispatch/engine.js';
import { savePing } from './riderStore.js';
import { idParams, uuid } from './orders.js';

const self = async (req) => {
  if (req.user.role !== 'admin' && req.user.sub !== req.params.id) throw forbidden();
};
const preHandler = [requireRole('rider', 'admin'), self];
const base = { tags: ['riders'], security: [{ bearer: [] }] };

export default async function riderRoutes(app) {
  app.post('/api/riders/:id/location', {
    preHandler,
    schema: {
      ...base,
      params: idParams,
      body: {
        type: 'object',
        required: ['lat', 'lng'],
        properties: {
          lat: { type: 'number', minimum: -85, maximum: 85 },
          lng: { type: 'number', minimum: -180, maximum: 180 },
        },
      },
    },
  }, async (req) => {
    await savePing(req.params.id, req.body.lat, req.body.lng);
    return { ok: true };
  });

  app.get('/api/riders/:id/offers', { preHandler, schema: { ...base, params: idParams } }, async (req) => {
    const { rows } = await query(
      `SELECT id AS offer_id, order_id, expires_at FROM offers
        WHERE rider_id=$1 AND status='pending' AND expires_at > clock_timestamp() ORDER BY created_at`,
      [req.params.id],
    );
    return { offers: rows };
  });

  app.post('/api/riders/:id/offers/:offerId/accept', {
    preHandler,
    schema: {
      ...base,
      params: { type: 'object', required: ['id', 'offerId'], properties: { id: uuid, offerId: uuid } },
    },
  }, async (req) => acceptOffer(req.params.id, req.params.offerId));
}
