# BRUZ MANAGER

Minimal Vercel starter with official Instagram Business Login (OAuth).

## Vercel environment variables

Set these in Project Settings → Environment Variables:

- `IG_APP_ID`: Instagram App ID from Meta App Dashboard → Instagram → API setup with Instagram Login.
- `IG_APP_SECRET`: Instagram App Secret from the same section. Keep it server-side.
- `IG_REDIRECT_URI`: `https://YOUR-VERCEL-DOMAIN/api/instagram?action=callback` (must exactly match the redirect URI configured in Meta).
- `IG_SESSION_SECRET`: a random secret of at least 32 characters.

Deploy the project, then add the exact redirect URI in Meta Business Login settings.

## Routes

- `GET /api/instagram?action=login` starts OAuth.
- `GET /api/instagram?action=callback` validates state, exchanges the code, obtains a long-lived token, and checks the professional profile.
- `GET /api/instagram?action=status` reports the connected account without exposing its token.
- `POST /api/instagram?action=logout` clears the encrypted session cookie.

The app requests only `instagram_business_basic` initially. Publishing, comments, and messaging require their own permissions and Meta configuration/review. This starter stores the encrypted token in an HttpOnly cookie; a production multi-user service should use a persistent encrypted database and a token-refresh job.

Only Instagram Professional (Business or Creator) accounts are supported by this login flow.
