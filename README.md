# Email List Cleaner

A simple web app to clean and validate email CSV lists — **entirely in your
browser**. Upload a CSV, get back a cleaned version. No backend, no uploads:
your list never leaves your device (only bare domain names are sent to a public
DNS-over-HTTPS resolver to check MX records).

## What it does

- **Syntax check** — removes malformed addresses.
- **Domain (MX) check** — verifies the domain can actually receive mail, using
  Google/Cloudflare DNS-over-HTTPS (cached per-domain, so a huge list only
  triggers a lookup for each *unique* domain).
- **Deduplicate** — drops repeated addresses (case-insensitive).
- **Remove disposable** — temp/throwaway inboxes (mailinator, etc.).
- **Remove role addresses** — `info@`, `admin@`, `sales@`, `support@` … (optional).

Outputs two files:
- `cleaned_emails.csv` — your original columns, only the surviving rows.
- `email_report.csv` — every row plus `_status` and `_reason` columns.

## What it does NOT do

It confirms an address is well-formed and its domain accepts mail. It does
**not** log into each mailbox — live mailbox verification requires an SMTP probe
(blocked on web hosts) or a paid API. For that step, use the companion Python
tool or a service like MillionVerifier.

## Run locally

It's a static site — just serve the folder:

```
python -m http.server 3000
```

Then open <http://localhost:3000>.

## Deploy

Any static host works (Vercel, Netlify, GitHub Pages, Cloudflare Pages). No
build step. On Vercel: import the repo and deploy — framework preset "Other",
no build command, output directory = project root.

## Tech

Plain HTML/CSS/JS. CSV parsing via [PapaParse](https://www.papaparse.com/)
(loaded from CDN). Zero dependencies to install.
