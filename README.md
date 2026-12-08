# NaamJaap Master Backend & Central Admin Dashboard

## 3-Part Architecture
1. **Secure Backend** (`src/server.js`, `src/db.js`, `src/aiEngine.js`, `src/security.js`):
   - SQLite WAL database (`naamjaap_master.db`)
   - AES-256-GCM encryption for all AI provider API keys (`MASTER_ENCRYPTION_KEY`)
   - Salted `scrypt` admin passwords + role-based permissions (`super_admin`, `editor`, `viewer`) + immutable audit logs
   - Daily AI 40-story scheduler + multi-provider fallback (`Gemini`, `OpenAI`, `Groq`, `OpenRouter`, `HuggingFace`)
2. **Central Admin Dashboard** (`public/index.html`, `public/app.js`, `public/styles.css`):
   - Served at `/admin` (or `/`)
   - Overview metrics, AI provider & encrypted key management, Story edit/approve/reject/delete, Maintenance Mode, Feature toggles, Home Content, Announcements, Categories, Book verses, Notifications, and Security/Audit Logs.
3. **Thin-Client Android App** (`/root/NaamJaap/app`):
   - Zero AI keys, zero AI config/admin UI in APK — syncs automatically via `/api/app/bootstrap`.

## Quick Start
```bash
cd /root/NaamJaap/backend
cp .env.example .env
# Edit .env with strong ADMIN_PASSWORD and your GEMINI_API_KEY / fallback keys (or configure keys in /admin UI)
npm test
npm start
```
Then open `http://localhost:8787/admin` in your browser.
