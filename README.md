# Foundation site
1. npm install
2. cp .env.example .env  (add your Stripe keys)
3. npm start  -> http://localhost:3000
4. Webhook: stripe listen --forward-to localhost:3000/api/stripe-webhook
Replace "Olir Foundation", team names and copy in public/index.html and server.js.
