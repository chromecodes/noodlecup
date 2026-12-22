# @noodlecup/extension

Optional Chrome / Edge Manifest V3 companion for the Noodlecup browser agent. It lets Noodlecup control tabs **already open and logged in** in your own browser through the local loopback JSON-RPC bridge (`ws://127.0.0.1:4317/ws/browser-bridge`).

## Install (3 steps)

1. Build the bundle from the repo root: `pnpm --filter @noodlecup/extension build`
   (outputs a self-contained `apps/extension/dist/`).
2. Open `chrome://extensions` (or `edge://extensions`), enable **Developer mode**, click **Load unpacked**, and select the `apps/extension/dist` folder.
3. Click the **Noodlecup Browser Bridge** toolbar icon, paste your pairing token (and confirm the loopback server URL), toggle **Active tab only** if desired, then click **Connect**.

## Pairing & safety

- **Loopback only:** the extension only accepts `ws://127.0.0.1…` / `ws://localhost…` (or `wss://` loopback) server URLs; `manifest.json` requests only `http://127.0.0.1/*` and `http://localhost/*` host permissions.
- **Explicit token:** it never auto-connects without a user-entered pairing token. The token is stored only in `chrome.storage.local` and is never logged or echoed in errors. Auth rejection (`4001`) stops reconnect attempts.
- **Kill switch:** **Pause bridge** closes the socket, cancels pending RPCs, and detaches `chrome.debugger`. **Active tab only** restricts actions to the active tab.
- **No credential export:** there is no cookie or credential dump RPC. Only the 16 `BrowserDriver` actions are exposed.
- **Human takeover:** CAPTCHA/2FA/login requests surface a browser notification and badge so you complete the challenge yourself in your tab.

## Development

```bash
pnpm --filter @noodlecup/extension build
pnpm --filter @noodlecup/extension typecheck
pnpm vitest run apps/extension packages/browser
```
