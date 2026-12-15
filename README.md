# How to Build a REST API with Node.js, Express and MySQL

Learn to build a REST API from scratch using modern JavaScript, Express 5 and MySQL. This tutorial demonstrates CRUD, authentication, authorization, validation and error handling without introducing advanced architectural layers.

- **This branch:** JavaScript tutorial.
- **[main](https://github.com/Juliest88/mysql-node-express/tree/main):** advanced TypeScript implementation.
- **[legacy/javascript](https://github.com/Juliest88/mysql-node-express/tree/legacy/javascript):** original historical code; not recommended for new applications.

## 1. Prerequisites

Install Node.js 22 or 24 (LTS), npm, and MySQL 8.4 LTS (or another supported MySQL 8 release). You can use your existing local MySQL server. No Docker or Make is required. Node's built-in environment-file loading and watch mode are used.

## 2. Download the tutorial

```sh
git clone --branch tutorial/javascript https://github.com/Juliest88/mysql-node-express.git
cd mysql-node-express
npm ci
```

## 3. Create a database

Connect using a local MySQL administrator account:

```sh
mysql -u root -p
```

Create a database and dedicated local database account. Replace the example password with your own strong password.

```sql
CREATE DATABASE IF NOT EXISTS test_db CHARACTER SET utf8mb4;
CREATE USER 'tutorial_user'@'localhost' IDENTIFIED BY 'replace-with-your-own-password';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE
  ON test_db.* TO 'tutorial_user'@'localhost';
EXIT;
```

If that database user already exists, reuse your existing credentials rather than creating it again. Import the schema from the project root:

```sh
mysql -h 127.0.0.1 -u tutorial_user -p test_db < src/db/create-user-db.sql
```

The SQL script never drops your existing table or data. It is intended for a fresh tutorial database, not for upgrading existing schemas.

## 4. Configure the application

```sh
cp .env-example .env
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

On Windows use `Copy-Item .env-example .env` in PowerShell; for SQL redirection use Command Prompt or WSL. Enter your database password and the generated JWT secret into .env. Never commit .env.

## 5. Start the server

```sh
npm start
```

During development, use `npm run dev` to restart automatically when files change.

Open [Swagger UI](http://localhost:3331/api-docs) for interactive endpoint documentation.

## 6. Create your first user

In Swagger, expand **POST /api/v1/users** and send this JSON:

```json
{
  "username": "ada",
  "first_name": "Ada",
  "last_name": "Lovelace",
  "email": "ada@example.com",
  "password": "a-long-demo-password",
  "confirm_password": "a-long-demo-password",
  "age": 28
}
```

The server validates your input, hashes the password using bcrypt, and stores the user in MySQL. A successful registration returns HTTP 201 with the new ID and a Location header. Regular users cannot supply an admin role.

## 7. Log in

Send **POST /api/v1/users/login**:

```json
{
  "email": "ada@example.com",
  "password": "a-long-demo-password"
}
```

The response contains your user details and a JWT access token. Copy the token into Swagger's **Authorize** dialog, then call **GET /api/v1/users/whoami** to see your authenticated profile. The password hash is never returned.

## 8. Explore the REST API

| Method | Endpoint | Access |
| --- | --- | --- |
| POST | /api/v1/users | Public registration |
| POST | /api/v1/users/login | Public login |
| GET | /api/v1/users/whoami | Authenticated |
| GET | /api/v1/users | Admin |
| GET | /api/v1/users/username/:username | Admin |
| GET | /api/v1/users/id/:id | Owner or admin |
| PATCH | /api/v1/users/id/:id | Owner or admin |
| DELETE | /api/v1/users/id/:id | Owner or admin |

To update your own profile, send PATCH /api/v1/users/id/{id} using the ID returned by login, with JSON such as `{"age": 29}`. DELETE removes that account and returns HTTP 204.

To explore admin-only routes, a trusted local database administrator can assign the Admin role directly in MySQL. Role changes are deliberately not exposed through the API.

## 9. Understand the project

```text
src/
  app.js          Express application and middleware
  server.js       Database startup and HTTP listener
  config/         Environment configuration and OpenAPI (JSON)
  db/             Connection pool and SQL schema
  models/         SQL queries
  controllers/    HTTP request handlers
  routes/         API endpoints
  middleware/     Authentication, validation and errors
  utils/          Small reusable helpers
```

A typical request follows: Route → Middleware → Controller → Model → MySQL.

The model uses parameterized SQL queries to separate values from SQL. Public queries select explicit fields and only the login query retrieves the password hash. The authentication middleware verifies the JWT, loads the user and checks their permissions before the controller runs.

## Security basics

- Helmet sets defensive HTTP headers; local HTTP disables only HSTS and CSP's HTTPS upgrade directive.
- CORS is off by default because Swagger uses the same origin. Set CORS_ORIGIN to an exact frontend origin (for example http://localhost:5173) if needed. CORS is not authentication.
- The API limits JSON bodies to 16 KB, rejects compressed bodies, and returns consistent JSON errors.
- Global, login and registration rate limits use separate in-memory counters. The server binds to 127.0.0.1 by default.
- Validation rejects unknown fields, including role, and controllers use only validated data. Password hashes never appear in public responses.
- Passwords are hashed with bcrypt, JWTs expire after one hour, and account permissions are checked against the database on every protected request.
- API responses are not cached. Keep JWT secrets and database passwords in .env, outside version control.

## What this tutorial does not cover

This is a small educational, single-instance application, not a production-ready identity service. JWTs expire after one hour; there are no refresh tokens, token revocation on password change, account recovery, email verification or distributed rate limiting. Registration conflicts return 409 and can reveal that a username or email already exists. For a real deployment, use HTTPS, restricted CORS, managed secrets and appropriate authentication and security controls.

See the advanced TypeScript edition on main for more sophisticated architecture and production trade-offs.

Enjoy building! 
