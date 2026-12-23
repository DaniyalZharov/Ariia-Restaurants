# Staff accounts

Start with the [database setup](postgres-setup.md). A staff account needs a database record and membership in the restaurant. Public sign-up is disabled.

## First sign-in

Generate a private secret in a local terminal.

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

Paste the result into `BETTER_AUTH_SECRET` in `.env.local`. Set `BETTER_AUTH_URL=http://localhost:3000` once. Restart Next.js if it was already running.

Create an account for the demo restaurant from an interactive terminal in the project root.

```sh
npm run staff:create -- --email staff@example.com --restaurant rst_ariia
```

Enter the new password twice. Input stays hidden. Use 12 to 200 characters and keep it out of the command line. The stand-alone `--` passes the remaining flags to the script. Running the command again keeps an existing password and adds the membership if needed.

Start `npm run dev` and visit [staff sign-in](http://localhost:3000/staff/login). Select **Ariia** to open the [inbox](staff-inbox.md). The CLI takes the ID `rst_ariia`, while the browser URL uses the slug `ariia`.

## Troubleshooting

- **Invalid origin** — Check the exact scheme, host, and port in `BETTER_AUTH_URL`. Keep the same host during sign-in. Additional staff origins go in `BETTER_AUTH_TRUSTED_ORIGINS` as a comma-separated list of exact origins.
- **User not found** — Verify the email address and make sure the CLI and Next.js use the same application database.
- **Forgotten staff password** — From the project root, run `npm run staff:password -- --email staff@example.com` with the actual staff email. This replaces the password and revokes that account's sessions in one transaction.

## Guest phone and staff laptop

Keep staff sign-in on localhost. On a trusted private network, set `ARIIA_DEV_HOST` to the laptop's Wi-Fi IPv4 address alone. This permits the guest phone to load development assets. It leaves staff authentication settings unchanged.

Restart with `npm run dev -- --hostname 0.0.0.0`. Connect the phone to the same network. In the Table 7 link, replace `localhost` with the laptop address, keeping the port and `/r/ariia/t/7`. Use a local test database and stop the development server after the demo.

## Session behavior

The [auth configuration](../src/lib/auth/options.ts) uses database sessions with a fixed 12-hour lifetime. Each protected request checks the session and current restaurant membership. A shared login rate limit can affect several clients at once. Deployment would require reviewing the real proxy configuration, HTTPS, and the canonical origin.
