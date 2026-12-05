# Lead Management System — Backend (Module 1: Auth & User Management)

Node.js, Express, MongoDB (Mongoose), JWT, and bcrypt backend for Authentication and User Management.

## Setup

1. Install dependencies:
   ```bash
   cd backend
   npm install
   ```

2. Configure environment variables:
   ```bash
   cp .env.example .env
   ```
   Update `.env` with your `MONGODB_URI`, `MONGODB_TEST_URI`, `JWT_SECRET`, `FRONTEND_URL`, and `ADMIN_*` credentials.

3. Seed the initial admin user (skips automatically if an admin already exists):
   ```bash
   npm run seed
   ```

4. Start the server:
   ```bash
   npm run dev
   # or
   npm start
   ```

5. Run tests (requires `MONGODB_TEST_URI` pointing to a separate database from `MONGODB_URI`):
   ```bash
   npm test
   ```

## API Endpoints

All responses follow:
```json
{
  "success": true,
  "message": "...",
  "data": {}
}
```

### Auth
- `POST /api/auth/login` — Public (rate-limited). Authenticates active user and returns JWT + user profile.
- `GET /api/auth/me` — Protected (`admin`, `manager`, `sales`). Returns current user profile.
- `PUT /api/auth/change-password` — Protected (`admin`, `manager`, `sales`). Verifies current password, updates hash, and increments `tokenVersion`.

### Users
- `GET /api/users` — Protected (`admin`, `manager`). Lists users with optional `role`, `isActive`, `search`, `page`, `limit`.
- `POST /api/users` — Protected (`admin`). Creates a new user (`admin`, `manager`, or `sales`).
- `PUT /api/users/:id` — Protected (`admin`). Updates user details (admin cannot change their own role).
- `PATCH /api/users/:id/status` — Protected (`admin`). Activates or deactivates a user (admin cannot deactivate themselves).
- `PATCH /api/users/:id/password` — Protected (`admin`). Resets a user's password and increments `tokenVersion`.
