# VERDI | Carbon-conscious commuting

VERDI is a student-built prototype for helping commuters understand the estimated emissions from their journeys. It combines GPS-based trip plausibility checks, a carbon-savings calculator, a demo credit wallet and a campus reward catalog.

## What works in the codebase

| Capability | Implementation |
| --- | --- |
| Trip tracking | Start a trip, record browser GPS samples, finish near the destination and calculate distance. Manual credit-bearing trip submissions are disabled. |
| Carbon estimates | Compare distance × transport-mode factor against a 170 g CO₂/km car baseline. Credits accrue at one per 10 estimated grams saved. |
| Wallet | Record trip-earned credits and reward redemptions in MongoDB; a voucher expiry job runs every five minutes. |
| Route planning | Address search, Leaflet maps, route comparisons and saved routes. |
| Community | Trip history, achievements, carbon passport and leaderboards. |
| Authentication | Google OAuth, server-side sessions stored in MongoDB and authenticated API routes. |

The catalog and voucher QR codes demonstrate a reward workflow. They are not evidence of actual campus partnerships, integrated bike locks or an attendant verification system.

## GPS checks and limitations

Server-side logic checks sample coordinates and accuracy (maximum 500 m), increasing timestamps, minimum 2 seconds between samples, transport-mode speed bounds, trip duration (minimum 30 seconds), sample count (minimum 3), distance (0.1–1,000 km) and proximity to the destination (150 m). Credits are issued in a database transaction after the trip passes these checks.

These checks detect some implausible trips but cannot prove that a client-supplied GPS trace or chosen transport mode is genuine. Device spoofing, GPS drift and deliberately fabricated plausible routes remain limitations. Do not use VERDI as a production fraud-prevention system.

## Architecture

```text
Browser (React + TypeScript + Vite + Leaflet)
    | Google sign-in / credentialed REST API
    v
Express API (Node.js)
    | controllers: trips and GPS checks, routing, carbon,
    | wallet, rewards, passport, leaderboard
    v
MongoDB (users, trips, sessions, transactions, vouchers)
```

## Run locally

Prerequisites: Node.js 22.12+ (Vite 8), npm, a **test** MongoDB replica set or Atlas development database (transactions require a replica set), and Google OAuth development credentials. Never commit credentials or point local tests at production.

1. From the root, configure the API:

```bash
cd backend
npm ci
cp .env.example .env
```

Fill in `MONGO_URI`, a long random `SESSION_SECRET`, `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. For localhost set these values:

```dotenv
PORT=5000
NODE_ENV=development
FRONTEND_URL=http://localhost:5173
GOOGLE_CALLBACK_URL=http://localhost:5000/api/auth/google/callback
```

Register the exact callback URL in your Google OAuth application. To start the server, run:

```bash
npm run dev
```

2. Start the frontend in a separate terminal from the repository root:

```bash
cd frontend
npm ci
cp .env.example .env
# Set VITE_API_BASE_URL=http://localhost:5000 in .env
npm run dev
```

Open http://localhost:5173. The API health check is http://localhost:5000/api/health.

Optional: populate the example reward catalog using `node src/seeds/rewards.seed.js` inside `backend` ONLY after confirming the configured database is a disposable test database. This seed writes data.

## Verification

```bash
cd backend
npm test
cd ../frontend
npm ci
npm run build
```

The backend's five dependency-free tests cover known carbon examples, invalid distance/mode rejection, credit rounding, voucher code format and the credentialed CORS allowlist. An example with a 5 km bus ride uses 89 g/km and estimates 445 g emitted vs 850 g by car: 405 g saved, resulting in 40 demo credits. These values follow the constants currently in code.

### Carbon model assumptions

The configured emission factors (in g/km) are car 170, motorcycle 103, bus 89, electric car 50, cycling 0 and walking 0. They are illustrative estimates, not independently verified measurements or certified carbon offsets. The model omits lifecycle emissions, vehicle occupancy, actual engine efficiency and local electricity mix. Displayed equivalents are approximations.

### Remaining validation

- Verify the OAuth flow, MongoDB transactions, location permissions, route provider behavior and credit/redemption lifecycle against a development deployment.
- Add database/API integration tests, adversarial GPS fixtures, and atomic reward redemption with idempotency.
- Review location retention, consent and privacy controls before real users provide travel data.
- Validate emission factors with published methodology and validate any reward partners before claiming real benefits.
