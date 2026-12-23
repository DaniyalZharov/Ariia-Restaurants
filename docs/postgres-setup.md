# Local PostgreSQL setup

Ariia reads the demo menu from TypeScript files. Checkout and staff sign-in need a running PostgreSQL server. These steps assume a fresh local PostgreSQL 17 installation and Node.js 24.

## Create the databases

Run `psql -h localhost -U postgres -d postgres` in a terminal. On Windows, if `psql` is outside your PATH, open SQL Shell (psql) from the Start menu and connect as the local administrator.

For a fresh installation, run these commands inside psql. The password prompt sets a password for the application role. Use a unique local value.

```sql
CREATE ROLE ariia_app LOGIN;
\password ariia_app
CREATE DATABASE ariia OWNER ariia_app;
CREATE DATABASE ariia_test OWNER ariia_app;
\q
```

The second database is optional if you only want to run the app. Reuse existing databases only if you know their purpose. The integration tests write and remove fixtures, so give them a disposable database of their own.

## Configure the project

In the folder with `package.json`, copy `.env.example` to `.env.local`. On Windows use `Copy-Item .env.example .env.local`. On macOS or Linux use `cp .env.example .env.local`. Keep existing settings if you already have a local file.

- Replace `REPLACE_ME` in `DATABASE_URL` with the URL-encoded password for `ariia_app`. For example, write an @ character as `%40`.
- For integration tests, uncomment `DATABASE_URL_TEST` and set its password too. Verify the database name ends in `/ariia_test`.
- For staff sign-in, generate a secret using the command in [staff setup](staff-auth-setup.md) and set `BETTER_AUTH_URL` to the address you actually open.

The npm scripts accept both `.env` and `.env.local`. A message saying that the unused one is missing is normal. Keep the settings in one place and restart the server after edits.

## Apply migrations

If needed, run `npm ci` first. Then run `npm run db:migrate`. The [migration runner](../src/lib/orders/db/migrate.ts) applies pending SQL files in version order and records them in `schema_migrations`. A second run should report that the schema is up to date.

For schema changes, add a new numbered [migration](../src/lib/orders/db/migrations) such as `006_short_description.sql`. Keep previously applied files intact. The runner uses a transaction and an advisory lock so two runners can start together.

## Verify the test database

Check that the application and test URLs point to different databases before running either command.

```sh
npm run db:migrate:test
npm run test:db
```

The test suites skip if `DATABASE_URL_TEST` is missing or exactly matches `DATABASE_URL`. Check the skipped count in the output. Two differently formatted URLs can still point to the same database.

## Common problems

| Symptom | What to check |
| --- | --- |
| `DATABASE_URL is not set` | Put `.env.local` beside the package file in the folder where you start Next.js. |
| `ECONNREFUSED` | Check the PostgreSQL service, host, and port. |
| Password authentication failed | Check the database role and password by running `psql -h localhost -U ariia_app -d ariia`. The staff login uses separate credentials. |
| Missing table or relation | Check the database name in the migration log and apply the migrations there. |
