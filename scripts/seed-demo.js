// Creates the demo logins listed in README.md. Safe to run again.
//   BASE_URL=https://your-app node scripts/seed-demo.js
import { call } from '../test/helpers.js';

const password = 'DemoPass123!';
const spot = { lat: 28.67, lng: 77.45 };

for (const role of ['customer', 'restaurant', 'rider']) {
  const email = `${role}@demo.tomato.test`;
  const res = await call('POST', '/api/auth/register', { body: { email, password, role, ...spot } });
  if (res.status === 201) console.log(`created ${email} (id ${res.body.id})`);
  else if (res.status === 409) {
    const login = await call('POST', '/api/auth/login', { body: { email, password } });
    console.log(login.status === 200 ? `exists  ${email} (id ${login.body.id})` : `${email}: exists with another password`);
  } else {
    console.error(`${email}: ${res.status} ${JSON.stringify(res.body)}`);
    process.exitCode = 1;
  }
}
