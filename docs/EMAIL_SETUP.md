# Email Delivery Setup — Brevo Custom SMTP + Supabase Auth

## 1. Why Brevo + Supabase Custom SMTP?

Supabase's built-in default email sender has strict rate limits (intended only for quick prototyping). Configuring **Brevo Custom SMTP** inside Supabase Cloud lets **Supabase keep 100% ownership of authentication** (tokens, verification, password recovery, sessions, JWTs) while **Brevo handles reliable transactional email delivery**.

- No Nodemailer or Brevo SDK is added to our monorepo.
- **No** `BREVO_API_KEY` or `SMTP_PASSWORD` is required in `apps/web/.env` or `apps/server/.env`.
- Your existing Brevo **REST API key** can be reserved for optional order-status notifications in a future phase (not implemented in Phase 3.1).

## 2. SMTP Key vs REST API Key (Important!)

| Key Type                      | Where Created in Brevo                    | Used By                                                                   |
| ----------------------------- | ----------------------------------------- | ------------------------------------------------------------------------- |
| **SMTP Key** (`xsmtpsib-...`) | Brevo → **SMTP & API** → **SMTP** tab     | Supabase Custom SMTP Password                                             |
| **API Key** (`xkeysib-...`)   | Brevo → **SMTP & API** → **API Keys** tab | Future optional REST notifications (do **not** paste into Supabase SMTP!) |

## 3. Brevo Setup Checklist (Manual)

1. **Verify sender address:** Brevo → **Senders, Domains & Dedicated IPs** → **Senders** → add and verify the email you want emails sent from (e.g., `no-reply@yourdomain.com` or your verified Gmail for testing).
2. _(Recommended for production)_ **Authenticate your domain:** Add Brevo's DKIM / DMARC / Brevo-code DNS records so confirmation emails land in the inbox instead of spam.
3. **Copy SMTP credentials:** Brevo → **SMTP & API** → **SMTP** tab:
   - Host: `smtp-relay.brevo.com`
   - Port: `587` (STARTTLS)
   - Login (username): your Brevo SMTP login email
   - Password: generate a new **SMTP Key** (copy once and save safely).
4. **Disable link/click tracking for auth emails:** Brevo → **Settings** / **Transactional** — disable click tracking where supported so rewritten URLs do not break Supabase verification tokens or trigger email-scanner prefetching.
5. **Free-plan awareness:** Brevo's free tier enforces a daily sending cap (typically 300 emails/day). Monitor quota in Brevo's dashboard before running bulk manual tests.

## 4. Supabase Cloud Custom SMTP Setup (Manual)

Open **Supabase Dashboard → Project `Twiggy-Genie` (`hidsitsmmiknfbzcxted`) → Authentication → Emails → SMTP Settings**:

1. Toggle **Enable Custom SMTP** ON.
2. Enter:
   - **Sender email:** your verified Brevo sender address
   - **Sender name:** `Twiggy Genie`
   - **Host:** `smtp-relay.brevo.com`
   - **Port number:** `587`
   - **Username:** Brevo SMTP login
   - **Password:** generated Brevo **SMTP Key** (NOT the API key)
   - **Minimum interval per user:** `60` seconds (matches the frontend 60s resend cooldown)
3. Click **Save**.

> **Security:** Never commit SMTP keys or API keys to Git, Docker images, GitHub Actions, or `.env` files. They stay solely inside Supabase Cloud's encrypted SMTP settings.

## 5. Redirect URLs (Local & Production)

Open **Authentication → URL Configuration**:

- **Site URL (local dev):** `http://localhost:5173`
- **Redirect URLs:**
  - `http://localhost:5173/login`
  - `http://localhost:5173/reset-password`
  - _(Add your deployed Vercel domain later, e.g. `https://your-app.vercel.app/login` and `https://your-app.vercel.app/reset-password`)_

## 6. Branded Email Templates

Templates live in `supabase/templates/` and use official Supabase GoTrue variables (`{{ .ConfirmationURL }}`, `{{ .Email }}`, `{{ .NewEmail }}`, `{{ .SiteURL }}`):

| File                                                             | Supabase Dashboard Template | Suggested Subject                     |
| ---------------------------------------------------------------- | --------------------------- | ------------------------------------- |
| [confirm-signup.html](../supabase/templates/confirm-signup.html) | **Confirm signup**          | `Confirm your Twiggy Genie email`     |
| [reset-password.html](../supabase/templates/reset-password.html) | **Reset password**          | `Reset your Twiggy Genie password`    |
| [change-email.html](../supabase/templates/change-email.html)     | **Change email address**    | `Confirm your new Twiggy Genie email` |
| [magic-link.html](../supabase/templates/magic-link.html)         | **Magic link**              | `Your Twiggy Genie sign-in link`      |

To apply: open **Authentication → Emails → Templates**, pick each template, set the subject above, paste the corresponding HTML file contents, and click **Save**.

## 7. Rate Limits

Open **Authentication → Rate Limits** and confirm sensible limits (do not disable limits to bypass SMTP errors):

- Keep **Confirm email** enabled.
- Set **Minimum interval per user** (`60s`) to align with the frontend cooldown timer in `SignupPage`, `LoginPage`, and `ForgotPasswordPage`.

## 8. Manual Verification Checklist (Brevo Transactional Logs)

1. Start locally: `npm run dev`.
2. Sign up at `http://localhost:5173/signup` with a real email you control.
3. Verify the **Check your email** screen appears with the **Resend verification email** button and 60s countdown.
4. Check **Brevo → Transactional → Logs** to confirm status `Delivered` with sender `Twiggy Genie`.
5. Click the confirmation link → confirms account and lands on `/login` → sign in cleanly.
6. Test `/forgot-password` → verify non-enumerating success message + reset email in Brevo logs → click link → lands on `/reset-password` → update password.
7. Test an expired/reused link → confirm friendly error banner appears instead of a blank screen or silent failure.

## 9. Troubleshooting

- **`535 Authentication failed`:** You likely pasted the Brevo **REST API key** instead of the **SMTP Key**, or used the wrong SMTP login.
- **Sender rejected:** Verify the sender email in Brevo **Senders** first; it must match Supabase's **Sender email** exactly.
- **Confirmation link opens invalid or expired:** Confirm the exact local and production `/auth/callback` and `/reset-password` URLs are in Supabase **Redirect URLs**. Verify the template and check Brevo click tracking settings.
- **Email lands in spam:** Authenticate a custom sending domain with DKIM/DMARC records in Brevo.
- **`Too many email requests` in UI:** Supabase or the 60s frontend cooldown blocked rapid resends; wait 60 seconds and retry.
