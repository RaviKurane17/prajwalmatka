# Matka Live — Real-Time Player Portal & Admin Control System

A full-stack **Online Matka Player Website (`/`) + Admin Control Panel (`/admin`)** built with HTML, CSS, JavaScript, Node.js, **MySQL (`mysql2/promise` with ACID transactions)**, and **Vercel Serverless** support, styled in a simple **White, Blue, Red, and Yellow** interface.

## Portals & Real-Time Features
- **Player / User Portal (`/`):**
  - Live Market Board (`Open Panna - Jodi - Close Panna`), Auto-sync every 3 seconds.
  - Player Login & Self-Registration (`9876543210` / `Player@123` demo account).
  - Live Bet Placement across all 7 Matka games (`Single Ank`, `Jodi`, `SP`, `DP`, `TP`, `Half Sangam`, `Full Sangam`) with Admin-enforced min/max limits and live Panna/Ank calculator.
  - Deposit & Withdraw Requests (approved/rejected in real time by Admin) + Passbook Ledger.
- **Admin Control Panel (`/admin`):**
  - **Real-Time User Control:** Block/Unblock players, Reset passwords, Set per-user min/max bet limits, Direct Deposit/Withdraw, Approve/Reject player wallet requests.
  - **Live Market & Bid Control:** Lock/Unlock betting on any market, Holiday toggle, Cancel & Refund pending user bets, Live Notice Banner & Maintenance Mode.
  - **Matka Calculation Engine:** 0–9 Ank Load & Cutting table, 220 Panna Combined Outcome Risk Simulator, 10×10 Jodi Matrix (`00–99`), Result Preview & Settlement, and Result Rollback.
- **Security:** `scrypt` password hashing, stateless HMAC-SHA256 signed `HttpOnly; SameSite=Strict` cookies (separate cookies for Admin & Player), `X-CSRF-Token` verification, login brute-force lockout, strict CSP headers, and Audit Log.

---

## Local Development (Quick Start)
```bash
npm install
node server.js
```
- **Player Portal:** `http://127.0.0.1:3456/` (Demo: `9876543210` / `Player@123`)
- **Admin Panel:** `http://127.0.0.1:3456/admin` (Demo: `admin` / `Admin@123`)

Without `MYSQL_URL`/`MYSQL_HOST`, the app automatically uses local JSON storage (`data/db.json`) for instant testing.

---

## Deploy to GitHub + Vercel + Cloud MySQL

1. **Create a Cloud MySQL Database** (recommended free/serverless options that work with Vercel):
   - **TiDB Cloud Serverless** (MySQL 8 compatible, free tier, instant `mysql://...` URI)
   - **Aiven for MySQL** or **Railway MySQL**
   - Tables from `sql/mysql-schema.sql` are **auto-created and seeded** on first boot!
2. **Push this repository to GitHub:**
   ```bash
   git init
   git add .
   git commit -m "Initial Matka Live Admin & Player System with MySQL and Vercel support"
   git branch -M main
   git remote add origin https://github.com/YOUR_USERNAME/YOUR_REPO.git
   git push -u origin main
   ```
3. **Import in Vercel & Set Environment Variables:**
   - Go to Vercel -> **Add New Project** -> Import your GitHub repo (Framework Preset: **Other**).
   - Add Environment Variables:
     - `AUTH_SECRET` = a long random secret string (64+ chars)
     - `MYSQL_URL` = your cloud MySQL connection URI (e.g. `mysql://user:pass@host:4000/matka_admin`)
     - `MYSQL_SSL` = `true`
   - Deploy! Visit `https://your-app.vercel.app/` for Players and `https://your-app.vercel.app/admin` for Admin.

## Run Automated Tests
```bash
npm test
```
