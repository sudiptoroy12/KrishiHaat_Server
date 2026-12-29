# 🌱 KrishiHaat — Backend API

The backend API for **KrishiHaat**, a Farm-to-Home Harvest Pre-Order Platform that connects farmers directly with buyers.

Built with **Node.js, Express.js, MongoDB, and Mongoose**, the API handles authentication, role-based authorization, crop and harvest batch management, orders, Stripe payments, image uploads, and AI-powered assistance.

## 🔗 Live Demo & Repositories

| Resource | Link |
|---|---|
| **Live Client** | https://krishi-haat-client-xi.vercel.app/ |
| **Backend API** | https://krishi-haat-server-henna.vercel.app/ |
| **Health Check** | https://krishi-haat-server-henna.vercel.app/api/health |
| **Client Repository** | https://github.com/sudiptoroy12/KrishiHaat_Client |
| **Server Repository** | https://github.com/sudiptoroy12/KrishiHaat_Server |

## ✨ Key Features

### 🔐 Authentication & Authorization
- Better Auth integration with MongoDB.
- Email and password authentication.
- Google OAuth integration.
- JWT session exchange for protected API requests.
- Role-based authorization: Admin, Operator, and Buyer.
- Admin-controlled operator verification.
- Verified operators only can create and manage harvest batches.
- Secure profile management.

### 🎭 Demo Login
- Dedicated demo login for Admin, Operator, and Buyer.
- Uses existing MongoDB accounts.
- Credentials are configured through backend environment variables.
- Browser sends only the requested demo role.
- Authentication uses the existing Better Auth email/password flow.
- Creates a real Better Auth session and exchanges it for the application's JWT.
- Role verification and operator verification remain enforced.
- Rate limiting protects demo login endpoints.

### 🌾 Crop Management
- Create and update crops.
- Activate or deactivate crops.
- Delete crops when no batches reference them.
- Admin-only management.

### 🛒 Harvest Batch Management
- Create, update, and delete harvest batches.
- Search by crop name and batch title.
- Filter by category and district.
- Sort by price and harvest date.
- Server-side pagination.
- Track total and available kilograms.
- Manage batch status: Open, Dispatched, Delivered, and Cancelled.
- Prevent unauthorized operators from managing another operator's batches.

### 📦 Order Management
- Buyers can reserve upcoming harvests.
- Server-side price and delivery charge calculation.
- Personal order history and status filtering.
- Operator access to buyers and order summaries for their batches.
- Inventory protection against overselling.

### 💳 Stripe Checkout
- Stripe Checkout integration in test mode.
- Server-side order total calculation.
- Secure webhook signature verification.
- Atomic inventory updates.
- Duplicate webhook protection.
- Payment records and order status synchronization.
- Admin refund management.

### 🖼️ Image Uploads with ImgBB
- Upload images directly from the device.
- Backend ImgBB integration.
- Returns hosted image URLs.
- Supports profile, crop, and batch images through the image upload workflow.
- ImgBB API key remains private on the server.

### 🤖 AI Harvest Assistant
- Google Gemini integration.
- Dedicated backend endpoint for the frontend chat.
- Uses live crop and open harvest batch information.
- Server-side API key management.
- Request rate limiting.
- Friendly error handling and bounded retries.

### 📊 Dashboard Statistics
- Buyer order and spending statistics.
- Operator batch, sales, and revenue statistics.
- Admin platform statistics and revenue overview.
- MongoDB aggregation pipelines without additional application collections.

## 🧰 Technology Stack

| Layer | Technologies |
|---|---|
| Runtime | Node.js |
| Backend Framework | Express.js |
| Language | JavaScript (ES Modules) |
| Database | MongoDB Atlas |
| ODM | Mongoose |
| Authentication | Better Auth |
| Authorization | JWT, Role Middleware |
| Payments | Stripe Checkout |
| AI | Google Gemini API |
| Image Hosting | ImgBB |
| Security | Helmet, CORS, Rate Limiting |
| Testing | Node.js Integration Tests |
| Deployment | Vercel |

## 🚀 Installation & Setup

### Prerequisites

- Node.js 20+
- npm
- MongoDB Atlas account or local MongoDB
- Stripe account
- Google Gemini API key
- ImgBB API key (for image uploads)

### 1. Clone the repository

```bash
git clone https://github.com/sudiptoroy12/KrishiHaat_Server.git
```

### 2. Navigate to the project

```bash
cd KrishiHaat_Server
```

### 3. Install dependencies

```bash
npm install
```

### 4. Configure environment variables

Create a `.env` file in the server root directory using `.env.example` as a reference.

```env
NODE_ENV=development
PORT=5000

MONGODB_URI=mongodb://127.0.0.1:27017/krishihaat

JWT_SECRET=your_jwt_secret
JWT_EXPIRES_IN=7d

BETTER_AUTH_SECRET=your_better_auth_secret
BETTER_AUTH_URL=http://localhost:5000
CLIENT_URL=http://localhost:3000

GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=

STRIPE_SECRET_KEY=
STRIPE_WEBHOOK_SECRET=
STRIPE_CURRENCY=bdt

CLIENT_PAYMENT_SUCCESS_URL=http://localhost:3000/payment/success?session_id={CHECKOUT_SESSION_ID}
CLIENT_PAYMENT_FAIL_URL=http://localhost:3000/payment/fail
CLIENT_PAYMENT_CANCEL_URL=http://localhost:3000/payment/cancel

GEMINI_API_KEY=
GEMINI_MODEL=gemini-3.8-flash
GEMINI_TIMEOUT_MS=20000

IMGBB_API_KEY=
```

Use the actual values from your own accounts. Never commit `.env` to GitHub.

### 5. Start the development server

```bash
npm run dev
```

The backend runs at:

```text
http://localhost:5000
```

Health check:

```text
http://localhost:5000/api/health
```

## 📜 Available Scripts

| Command | Description |
|---|---|
| `npm install` | Install dependencies |
| `npm run dev` | Start development server with Nodemon |
| `npm start` | Start production server |
| `npm test` | Run backend integration tests |
| `npm run seed` | Load the demo dataset |

## 📁 Project Structure

```text
src/
├── server.js
├── app.js
│
├── config/
│   ├── env.js
│   ├── db.js
│   ├── betterauth.js
│   ├── stripe.js
│   └── gemini.js
│
├── middlewares/
│   ├── verifyToken.js
│   ├── verifyRole.js
│   ├── rateLimit.js
│   ├── errorHandler.js
│   └── notFound.js
│
├── modules/
│   ├── user/
│   ├── crop/
│   ├── batch/
│   ├── order/
│   ├── payment/
│   ├── upload/
│   ├── ai/
│   └── stats/
│
├── services/
│   └── imgbb.js
│
├── routes/
│   └── index.js
│
└── utils/

seed/
└── seed.js

tests/
└── run-tests.mjs
```

The backend uses a feature-based modular architecture. Each feature generally follows:

```text
route → controller → service → model
```

The application maintains exactly five main business collections:

- `users`
- `crops`
- `batches`
- `orders`
- `payments`

Better Auth maintains its authentication infrastructure collections separately.

## 🔌 API Endpoints

All API routes are prefixed with `/api`.

Successful responses use a consistent success structure. Errors return a message with the appropriate HTTP status.

### Authentication

| Method | Endpoint | Access |
|---|---|---|
| ALL | `/api/auth/*` | Better Auth |
| POST | `/api/auth/token` | Authenticated Better Auth session |
| POST | `/api/auth/demo-login` | Public, rate-limited demo login |

### Crops

| Method | Endpoint | Access |
|---|---|---|
| GET | `/api/crops` | Public |
| POST | `/api/crops` | Admin |
| PATCH | `/api/crops/:id` | Admin |
| DELETE | `/api/crops/:id` | Admin |

### Harvest Batches

| Method | Endpoint | Access |
|---|---|---|
| GET | `/api/batches` | Public |
| GET | `/api/batches/:id` | Public |
| GET | `/api/batches/mine` | Operator |
| POST | `/api/batches` | Verified Operator |
| PATCH | `/api/batches/:id` | Owner Operator |
| DELETE | `/api/batches/:id` | Owner Operator |
| PATCH | `/api/batches/:id/status` | Owner Operator |
| GET | `/api/batches/:id/orders` | Owner Operator |
| GET | `/api/admin/batches` | Admin |

Supported batch query parameters include:

- `search`
- `category`
- `district`
- `sort`
- `page`
- `limit`
- `status`

### Orders

| Method | Endpoint | Access |
|---|---|---|
| POST | `/api/orders` | Buyer |
| GET | `/api/orders/my` | Buyer |
| GET | `/api/orders/:id` | Order Owner |

### Payments

| Method | Endpoint | Access |
|---|---|---|
| POST | `/api/payment/webhook` | Stripe signature verification |
| POST | `/api/payments/webhook` | Stripe signature verification |
| GET | `/api/payment/session` | Authenticated Buyer |
| POST | `/api/payment/refunds` | Admin |
| GET | `/api/payments/my` | Buyer |
| GET | `/api/admin/payments` | Admin |

### Profile & Administration

| Method | Endpoint | Access |
|---|---|---|
| GET | `/api/profile` | Authenticated User |
| PATCH | `/api/profile` | Authenticated User |
| GET | `/api/admin/users` | Admin |
| PATCH | `/api/admin/users/:id/verify` | Admin |

### Image Uploads

| Method | Endpoint | Access |
|---|---|---|
| POST | `/api/uploads/image` | Public, rate-limited |

The upload endpoint forwards images to ImgBB and returns the hosted image URL. The API key is never returned to the browser.

### Dashboard Statistics

| Method | Endpoint | Access |
|---|---|---|
| GET | `/api/user/stats` | Buyer |
| GET | `/api/operator/stats` | Operator |
| GET | `/api/admin/stats` | Admin |

### AI Assistant

| Method | Endpoint | Access |
|---|---|---|
| POST | `/api/ai/assistant` | Authenticated User |

## 🔐 Demo Login Configuration

KrishiHaat supports three demo roles:

| Role | Demo account |
|---|---|
| Admin | `admin@gmail.com` |
| Operator | `operator@gmail.com` |
| Buyer | `shuvo@gmail.com` |

The accounts must already exist in MongoDB and have the correct database roles. The operator must also be verified.

Configure the following variables in the backend `.env` file:

```env
DEMO_LOGIN_ENABLED=true

DEMO_ADMIN_EMAIL=admin@gmail.com
DEMO_OPERATOR_EMAIL=operator@gmail.com
DEMO_BUYER_EMAIL=shuvo@gmail.com

DEMO_LOGIN_PASSWORD=your-shared-demo-password
```

For accounts with different passwords, use:

```env
DEMO_ADMIN_PASSWORD=
DEMO_OPERATOR_PASSWORD=
DEMO_BUYER_PASSWORD=
```

Individual role passwords override the shared `DEMO_LOGIN_PASSWORD`.

The frontend sends only the requested role to the backend. Passwords and demo credentials remain server-side.

**Important:**
- Restart the backend after modifying `.env`.
- Configure the same variables in the production backend environment.
- Never commit demo passwords to GitHub.
- Demo login must never bypass Better Auth password verification or database role checks.

## 🔑 Authentication Architecture

KrishiHaat uses two authentication layers.

1. **Better Auth:** Handles email/password authentication, Google sign-in, account management, and sessions.
2. **Application JWT:** The client exchanges its Better Auth session through `/api/auth/token` and uses the resulting JWT for protected API requests.

The backend verifies JWTs and re-reads user roles from MongoDB before granting access.

Access rules:

- `401 Unauthorized`: Missing, invalid, or expired authentication.
- `403 Forbidden`: Authenticated user does not have the required role or operator verification.

## 💳 Payment Architecture

Stripe Checkout is used for payment processing.

1. The buyer creates an order.
2. The backend calculates the total amount using database batch information.
3. The backend creates a Stripe Checkout Session.
4. The buyer completes payment through Stripe.
5. Stripe sends a signed webhook to the backend.
6. The backend verifies the event and updates payment and order records.
7. Available batch stock is decremented atomically.

The frontend never determines whether an order is paid.

### Stripe Webhook

Local endpoint:

```text
http://localhost:5000/api/payment/webhook
```

Production endpoint:

```text
https://krishi-haat-server-henna.vercel.app/api/payment/webhook
```

For local testing:

```bash
stripe listen --forward-to localhost:5000/api/payment/webhook
```

Store the generated webhook signing secret in `STRIPE_WEBHOOK_SECRET`.

## 🤖 AI Assistant

The AI assistant uses Google's Gemini API through the backend.

Endpoint:

```text
POST /api/ai/assistant
```

Request:

```json
{
  "message": "Which mango harvest batches are currently available?"
}
```

Response:

```json
{
  "reply": "..."
}
```

The backend supplies live open-batch and active-crop data to the AI model. The Gemini API key is never exposed to the client.

The endpoint applies account-based rate limiting and handles provider errors with bounded retries.

## 🗄️ MongoDB & Seed Data

The backend uses MongoDB Atlas in production.

The optional seed command:

```bash
npm run seed
```

loads the development demo dataset, including users, crops, harvest batches, orders, and payment records.

The seed script is designed to be idempotent and refuses to run in production mode.

**Never run destructive test or seed operations against the production database.**

Use a separate test database for integration testing.

## 🧪 Testing

Run the integration suite:

```bash
npm test
```

The tests cover:

- Authentication and authorization.
- Profile management.
- Admin user management.
- Crop CRUD.
- Batch creation and status transitions.
- Server-side order calculations.
- Stripe webhook validation.
- Duplicate webhook protection.
- Overselling prevention.
- Refund handling.
- AI assistant behavior.
- Dashboard statistics.
- Demo login and role verification.

The test suite uses an isolated database and local service mocks. Always confirm the test database configuration before running tests.

## 🌐 Deployment on Vercel

Production API:

https://krishi-haat-server-henna.vercel.app/

### Deployment configuration

1. Import the server repository into Vercel.
2. Configure the required environment variables.
3. Ensure MongoDB Atlas allows connections from the deployment environment.
4. Set the production frontend URL in `CLIENT_URL`.
5. Configure Better Auth trusted origins and Google OAuth where applicable.
6. Configure Stripe webhook settings.
7. Configure Gemini and ImgBB API keys.
8. Configure demo login variables if public demo login is enabled.
9. Deploy the application.
10. Verify the API health endpoint.

Health check:

```text
https://krishi-haat-server-henna.vercel.app/api/health
```

The database should report a connected state.

### Production Environment Variables

| Variable | Purpose |
|---|---|
| `NODE_ENV` | Production environment |
| `PORT` | Server port |
| `MONGODB_URI` | MongoDB connection string |
| `JWT_SECRET` | Application JWT signing secret |
| `JWT_EXPIRES_IN` | JWT expiration |
| `BETTER_AUTH_SECRET` | Better Auth secret |
| `BETTER_AUTH_URL` | Better Auth server URL |
| `CLIENT_URL` | Frontend CORS/trusted-origin configuration |
| `GOOGLE_CLIENT_ID` | Google OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | Google OAuth secret |
| `STRIPE_SECRET_KEY` | Stripe test-mode secret key |
| `STRIPE_WEBHOOK_SECRET` | Stripe webhook signing secret |
| `STRIPE_CURRENCY` | Payment currency |
| `CLIENT_PAYMENT_SUCCESS_URL` | Successful payment redirect |
| `CLIENT_PAYMENT_FAIL_URL` | Failed payment redirect |
| `CLIENT_PAYMENT_CANCEL_URL` | Cancelled payment redirect |
| `GEMINI_API_KEY` | Gemini API key |
| `GEMINI_MODEL` | Gemini model |
| `GEMINI_TIMEOUT_MS` | Gemini request timeout |
| `IMGBB_API_KEY` | ImgBB image hosting key |
| `DEMO_LOGIN_ENABLED` | Enable or disable demo login |
| `DEMO_ADMIN_EMAIL` | Admin demo account email |
| `DEMO_OPERATOR_EMAIL` | Operator demo account email |
| `DEMO_BUYER_EMAIL` | Buyer demo account email |
| `DEMO_LOGIN_PASSWORD` | Shared demo password |
| `DEMO_ADMIN_PASSWORD` | Optional Admin-specific password |
| `DEMO_OPERATOR_PASSWORD` | Optional Operator-specific password |
| `DEMO_BUYER_PASSWORD` | Optional Buyer-specific password |

All private credentials must remain in backend environment variables.

## 🛡️ Security Practices

- Passwords are verified through Better Auth.
- JWT-protected endpoints verify authentication.
- Roles are checked against MongoDB.
- Unverified operators cannot create or manage batches.
- Prices and order totals are calculated on the server.
- Only verified Stripe webhooks can confirm successful payments.
- Atomic inventory updates prevent overselling.
- Duplicate webhook processing is protected.
- User-specific queries enforce ownership.
- Profile updates cannot change email, role, or verification status.
- API keys and database credentials are never exposed to the client.
- Rate limiting protects sensitive endpoints.
- CORS and security headers protect the API.

## 🌱 Project Vision

KrishiHaat aims to create a more transparent agricultural marketplace by connecting farmers directly with consumers.

Through harvest pre-orders, the platform helps buyers access fresh agricultural products while supporting fair farm-gate pricing and better harvest planning.

**KrishiHaat — From Farm to Your Home.**

---

**Developed as a Full Stack MERN project using Node.js, Express.js, MongoDB, Next.js, and modern web technologies.**