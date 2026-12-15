# Build a REST API with Node.js, Express and MySQL

JavaScript tutorial edition: simple MVC-style structure, ES modules, MySQL and JWT. The main branch contains the advanced TypeScript edition; legacy/javascript is the historical snapshot.

## Getting started

Use a supported Node.js LTS (22 or 24), npm and MySQL 8. Run from the project root:

```sh
git clone --branch tutorial/javascript https://github.com/Juliest88/mysql-node-express.git
cd mysql-node-express
npm ci
cp .env-example .env
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Create a local MySQL database named test_db and a dedicated user with access to it. Copy the generated secret into SECRET_JWT and set the database credentials in .env. On Windows use PowerShell Copy-Item instead of cp, or WSL.

```sh
mysql -u your_mysql_user -p test_db < src/db/create-user-db.sql
npm test
npm start
```

The schema script creates missing tables without deleting existing data; it is not a migration tool. Swagger UI is available at http://localhost:3331/api-docs.

## API access

| Endpoint | Access |
| --- | --- |
| POST /api/v1/users | Public registration |
| POST /api/v1/users/login | Public, rate limited |
| GET /api/v1/users/whoami | Authenticated |
| GET /api/v1/users | Admin |
| GET /api/v1/users/username/:username | Admin |
| GET /api/v1/users/id/:id | Owner or admin |
| PATCH /api/v1/users/id/:id | Owner or admin |
| DELETE /api/v1/users/id/:id | Owner or admin |

Registration accepts username, first_name, last_name, email, password, confirm_password and optional age. Passwords require at least 15 characters and at most 72 UTF-8 bytes. Login accepts email and password. Use Authorization: Bearer TOKEN for protected routes.

Roles cannot be assigned or changed through the API. A trusted database administrator can assign an admin for a local demo directly in MySQL.

## Structure

Routes define endpoints and policies. Middleware handles authentication, validation and errors. Controllers handle requests. Models perform parameterized database access. The db directory contains the connection pool and schema. The test directory contains focused regression tests.

## Limitations

Educational single-instance API: in-memory rate limiting, short-lived JWT access tokens, no refresh tokens or account verification. Duplicate registration returns 409 and can reveal account existence; production systems may need non-enumerating email-based registration. Use HTTPS, explicit CORS rules, shared rate limiting and further security testing in production. See main for advanced architecture.
