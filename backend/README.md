# QALB Backend

Node.js (ES modules) Express + PostgreSQL backend for QALB.

> **Safety Notice:** QALB is a research and monitoring prototype. It is not a medical device and must not be used for diagnosis or treatment decisions.

## Stage 1 — Foundation Setup

1. Copy environment variables:
   ```bash
   cp .env.example .env
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Run PostgreSQL migrations (ensure PostgreSQL is running and `DATABASE_URL` in `.env` is valid):
   ```bash
   npm run migrate
   ```
4. Start the server:
   ```bash
   npm start
   ```
5. Check health:
   ```bash
   curl http://localhost:4000/health
   ```
6. Run tests:
   ```bash
   npm test
   ```
