import { one, query } from '../db.js';
import { requireRole } from '../auth.js';
import { gatherFacts } from './support.js';

const opts = { preHandler: requireRole('admin'), schema: { tags: ['admin'], security: [{ bearer: [] }] } };

export default async function adminRoutes(app) {
  app.get('/api/admin/delays', opts, async () => {
    const { rows } = await query(
      `SELECT * FROM orders WHERE status NOT IN ('DELIVERED','CANCELLED') ORDER BY created_at LIMIT 200`,
    );
    const delayed = [];
    const summary = {};
    for (const order of rows) {
      const { delay } = await gatherFacts(order);
      if (!delay.delayed) continue;
      delayed.push({ order_id: order.id, status: order.status, reasons: delay.reasons });
      for (const r of delay.reasons) summary[r] = (summary[r] ?? 0) + 1;
    }
    return { summary, orders: delayed };
  });

  // Proof that dispatch invariants hold: every number here except counts must be zero.
  app.get('/api/admin/invariants', opts, async () =>
    one(`SELECT
      (SELECT count(*)::int FROM users WHERE role='rider' AND load > capacity) AS riders_over_capacity,
      (SELECT count(*)::int FROM (SELECT 1 FROM offers WHERE status='accepted' GROUP BY order_id HAVING count(*)>1) x) AS double_assigned_orders,
      (SELECT count(*)::int FROM users u WHERE role='rider' AND load <>
         (SELECT count(*) FROM orders o WHERE o.rider_id=u.id AND o.status IN ('ACCEPTED','READY','PICKED_UP'))) AS load_mismatches`));
}
