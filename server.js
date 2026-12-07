// Back-end: serves the site, lists projects, takes donations via Stripe Checkout.
require('dotenv').config();
const express = require('express');
const path = require('path');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const Database = require('better-sqlite3');
const Stripe = require('stripe');

const stripe = Stripe(process.env.STRIPE_SECRET_KEY);
const SITE = process.env.SITE_URL || 'http://localhost:3000';
const db = new Database('foundation.db');

db.exec(`
CREATE TABLE IF NOT EXISTS projects(
  id TEXT PRIMARY KEY, title TEXT, summary TEXT, goal INTEGER, raised INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS donations(
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT UNIQUE, name TEXT, email TEXT,
  amount_cents INTEGER, frequency TEXT, project TEXT, status TEXT DEFAULT 'pending',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP);
`);
if (!db.prepare('SELECT COUNT(*) c FROM projects').get().c) {
  const ins = db.prepare('INSERT INTO projects(id,title,summary,goal,raised) VALUES (?,?,?,?,?)');
  ins.run('meals', 'School meals', 'Hot lunches for 300 children.', 5000, 3200);
  ins.run('water', 'Village wells', 'Clean water for five villages.', 12000, 7400);
  ins.run('learning', 'Learning centres', 'Books, desks and teacher stipends.', 8000, 2100);
}

const app = express();
app.use(helmet({ contentSecurityPolicy: false }));

// Stripe webhook needs the raw body, so it is registered before express.json().
app.post('/api/stripe-webhook', express.raw({ type: 'application/json' }), (req, res) => {
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.STRIPE_WEBHOOK_SECRET);
  } catch { return res.status(400).send('Bad signature'); }

  if (event.type === 'checkout.session.completed') {
    const s = event.data.object;
    const row = db.prepare('SELECT * FROM donations WHERE session_id=?').get(s.id);
    if (row && row.status !== 'paid') {
      db.transaction(() => {
        db.prepare("UPDATE donations SET status='paid' WHERE session_id=?").run(s.id);
        if (row.project !== 'general')
          db.prepare('UPDATE projects SET raised = raised + ? WHERE id=?').run(Math.round(row.amount_cents / 100), row.project);
      })();
      // TODO: send receipt email to row.email (Stripe can also send receipts automatically).
    }
  }
  res.json({ received: true });
});

app.use(express.json({ limit: '10kb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/projects', (_req, res) => {
  res.json(db.prepare('SELECT id,title,summary,goal,raised FROM projects').all());
});

const donateLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 20 });
app.post('/api/donations', donateLimit, async (req, res) => {
  try {
    const { amount, name, email, frequency, project } = req.body || {};
    const dollars = Number(amount);
    if (!Number.isFinite(dollars) || dollars < 1 || dollars > 50000) return res.status(400).json({ error: 'Enter an amount between $1 and $50,000.' });
    if (!name || !/^\S+@\S+\.\S+$/.test(email || '')) return res.status(400).json({ error: 'Name and a valid email are required.' });
    const monthly = frequency === 'monthly';
    const valid = project === 'general' || db.prepare('SELECT 1 FROM projects WHERE id=?').get(project);
    if (!valid) return res.status(400).json({ error: 'Unknown project.' });

    const cents = Math.round(dollars * 100);
    const session = await stripe.checkout.sessions.create({
      mode: monthly ? 'subscription' : 'payment',
      customer_email: email,
      line_items: [{
        quantity: 1,
        price_data: {
          currency: 'usd', unit_amount: cents,
          product_data: { name: 'Donation to Olir Foundation' },
          ...(monthly && { recurring: { interval: 'month' } })
        }
      }],
      metadata: { project, name },
      success_url: `${SITE}/?thanks=1#donate`,
      cancel_url: `${SITE}/#donate`
    });
    db.prepare('INSERT INTO donations(session_id,name,email,amount_cents,frequency,project) VALUES (?,?,?,?,?,?)')
      .run(session.id, name.slice(0, 100), email.slice(0, 200), cents, monthly ? 'monthly' : 'once', project);
    res.json({ url: session.url });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Payment could not start.' });
  }
});

app.listen(process.env.PORT || 3000, () => console.log('Running on', SITE));
