# How to Build a REST API with Node.js, Express and MySQL

This is the finished example for learning how to build a REST API using modern JavaScript, Express 5 and MySQL. This tutorial demonstrates CRUD, authentication, authorization, validation and error handling without introducing advanced architectural layers.

- **This branch:** JavaScript tutorial.
- **[main](https://github.com/Juliest88/mysql-node-express/tree/main):** advanced TypeScript implementation.
- **[DEV.to article](https://dev.to/juliest88/how-to-build-rest-api-with-nodejs-express-and-mysql-31jk):** updated JavaScript tutorial for this branch.

## 1. Prerequisites

Install Node.js 22 or 24 (LTS), npm, and MySQL 8.4 LTS (or another supported MySQL 8 release). The API flow has been reported verified on MySQL 8.0.46, including first-time authentication and a database restart; MySQL 8.4 has not yet been independently verified. You can use your existing local MySQL server. No Docker or Make is required. Node's built-in environment-file loading and watch mode are used.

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

On Ubuntu or WSL, MySQL's root account may use socket authentication instead of a password. In that case, use `sudo mysql` to connect.

Create a database and dedicated local database account. Replace the example password with your own strong password.

```sql
CREATE DATABASE IF NOT EXISTS test_db CHARACTER SET utf8mb4;
CREATE USER 'tutorial_user'@'127.0.0.1' IDENTIFIED BY 'replace-with-your-own-password';
GRANT SELECT, INSERT, UPDATE, DELETE
  ON test_db.* TO 'tutorial_user'@'127.0.0.1';
EXIT;
```

Use a new, empty tutorial database. If the database user already exists, use your existing credentials and make sure it has only the required privileges. Import the schema as a database administrator from the project root:

```sh
mysql -u root -p test_db < src/db/create-user-db.sql
```

If your administrator uses socket authentication, run `sudo mysql test_db < src/db/create-user-db.sql` instead.

The SQL script never drops existing data. It is intended for a fresh tutorial database, not for upgrading existing schemas. In particular, older snapshots used the role name SuperUser instead of Member. If you used an older version, create a separate empty database and set DB_DATABASE accordingly. If your MySQL administrator uses a different login, use that account instead of root. The application account does not need CREATE, ALTER or DROP privileges.

## 4. Configure the application

```sh
cp .env.example .env
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

On Windows use `Copy-Item .env.example .env` in PowerShell; for SQL redirection use Command Prompt or WSL. Enter your database password and the generated JWT secret into .env. Never commit .env.

Keep `DB_HOST=127.0.0.1` to match the MySQL account created above. Using `localhost` may resolve to IPv6 (`::1`), which does not necessarily match that account.

### Troubleshooting: PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED

MySQL 8 may require full authentication for a new account or after a database restart. The tutorial allows mysql2 to retrieve the server's RSA public key only for a non-production connection to `127.0.0.1`. Keep `NODE_ENV=development` and `DB_HOST=127.0.0.1` for this local exercise. Public-key retrieval without TLS does not verify the server's identity; for a remote or production database, configure verified TLS instead.

## 5. Start the server

```sh
npm start
```

During development, use `npm run dev` to restart automatically when files change.

Open http://localhost:3331 to see the welcome response, then open [Swagger UI](http://localhost:3331/api-docs) for interactive endpoint documentation.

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
| GET | /api/v1/users | Admin (first 100 users) |
| GET | /api/v1/users/username/:username | Admin |
| GET | /api/v1/users/id/:id | Owner or admin |
| PATCH | /api/v1/users/id/:id | Owner or admin |
| DELETE | /api/v1/users/id/:id | Owner or admin |

To update your own profile, send PATCH /api/v1/users/id/{id} using the ID returned by login, with JSON such as `{"age": 29}`. Expect HTTP 200. You can update your first name, last name, or age. The API deliberately does not allow changing usernames, email addresses, passwords or roles. DELETE removes that account and returns HTTP 204.

New users have the Member role. To explore admin-only routes, a trusted local database administrator can assign the Admin role directly in MySQL. Role changes are deliberately not exposed through the API. The list endpoint returns at most 100 users ordered by ID; pagination is outside the scope of this example.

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

## Suggested learning order

If you want to build the application yourself instead of cloning the finished code, read the files in this order:

1. Create the MySQL table in src/db/create-user-db.sql.
2. Set up environment variables and the Express application in config/index.js, app.js and server.js. Read HttpException and the error middleware here: Express 5 forwards errors thrown by async handlers automatically.
3. Connect to MySQL in db/index.js and learn parameterized SQL in models/user.model.js.
4. Follow a request through routes/user.route.js and controllers/user.controller.js.
5. Read the validators to understand why input is checked before using it.
6. Follow registration, password hashing and login; then read auth.middleware.js and the permission helpers.
7. Read security.js and explore the API in Swagger.

After running the complete example, try these manual checkpoints in Swagger:

| Try this | Expected status |
| --- | --- |
| Register a new user | 201 Created |
| Register again with the same username and email | 409 Conflict |
| Log in with the correct credentials | 200 OK |
| Call whoami with the token | 200 OK |
| Call a protected endpoint without a token | 401 Unauthorized |
| Call the admin-only list as a Member | 403 Forbidden |
| Update your own age | 200 OK |
| Attempt to update your email with `{"email": "new@example.com"}` | 400 Bad Request |
| Call whoami again to confirm the age changed | 200 OK |
| Delete your account | 204 No Content |

## Security basics

- Helmet sets defensive HTTP headers; local HTTP disables only HSTS and CSP's HTTPS upgrade directive.
- CORS is off by default because Swagger uses the same origin. Set CORS_ORIGIN to an exact frontend origin (for example http://localhost:5173) if needed. CORS is not authentication.
- The API limits JSON bodies to 16 KB, rejects compressed bodies, and returns consistent JSON errors.
- Global (300 requests), login (10) and registration (10) rate limits use separate in-memory counters per IP address over 15 minutes. All login and registration attempts count toward their respective limits; the in-memory counters reset when the Node.js server restarts. The server binds to 127.0.0.1 by default.
- Validation rejects unknown fields, including role, and controllers use only validated data. Password hashes never appear in public responses.
- Passwords are hashed with bcrypt, JWTs expire after one hour, and account permissions are checked against the database on every protected request.
- API responses are not cached. Keep JWT secrets and database passwords in .env, outside version control.

## What this tutorial does not cover

This is a small educational, single-instance application, not a production-ready identity service. JWTs expire after one hour; there are no refresh tokens, credential changes, token revocation, account recovery, email verification, pagination or distributed rate limiting. Registration conflicts return 409 and can reveal that a username or email already exists. For a real deployment, use HTTPS, restricted CORS, managed secrets and appropriate authentication and security controls.

See the advanced TypeScript edition on main for more sophisticated architecture and production trade-offs.

Enjoy building! 
