# Zendo on a TRMNL display

Zendo can show your plan on a [TRMNL](https://trmnl.com) e-ink display. It has three screens, and each installation of the plugin shows one of them:

| Screen | Shows |
|---|---|
| **Today's to-dos** | Open tasks planned for today (timed ones first, with their time), unfinished tasks planned for an earlier day ("Leftover"), open tasks due today or overdue, and one next step per project blocked in today's week plan, as on the Today page. |
| **Today's schedule** | A time grid of the day with meetings (framed, with a bar on the left) and tasks planned for a time (dashed frame), the "now" line and the Today page's capacity line. |
| **Week** | The next five days from today as a table: per day the hours still unplanned, the appointments of the morning and of the afternoon (all-day ones and full-day workshops across both), and the plan blocks per project ("focus"). Rows take the height their content needs; nothing is cut off, a full cell ends in "+ n more". Days off appear only when something is planned on them. |

Install the plugin three times (one per screen) and put them into your TRMNL playlist. Each screen also has a compact version for TRMNL mashups (half or quarter screen).

**Privacy.** TRMNL's servers fetch and render the screens, so your plan passes through TRMNL. Private items follow the app's "hide private" switch (sidebar, key `h`): while it is on, private projects and tasks are not sent and private appointments only appear as "Busy" (time blocked for private projects still counts in what the week shows as unplanned, without a name); while it is off, the display shows them like the app does. The display picks up a change of the switch on its next refresh. Zendo stores no TRMNL tokens, only their SHA-256 hashes.

## How it works

Zendo acts as a TRMNL plugin ([TRMNL plugin docs](https://docs.trmnl.com/go/plugin-marketplace/introduction)):

1. **Start in Zendo (hosted).** Settings → **TRMNL displays** → **Connect a TRMNL** allows one installation during the next ten minutes. Without it, the installation page only says how to start. Locally this step is not needed.
2. **Install.** In TRMNL you click *Install*, and TRMNL sends your browser to `/trmnl/install`. You sign in (hosted: at the login proxy) and pick the screen; continue only if you started this installation yourself. The choice counts once and only for the user who opened the page. Zendo exchanges TRMNL's one-time code for an access token and sends you back to TRMNL, where you click *Save*.
3. **Confirm.** TRMNL calls `/trmnl/installed` with that token. Only now does the installation become active. If `ZENDO_TRMNL_ACCOUNTS` is set, the TRMNL account named there must be one of those; this catches mix-ups between accounts, while your approval in steps 1 and 2 is what decides.
4. **Screens.** Every refresh, TRMNL calls `/trmnl/markup` with the token. Zendo answers with HTML for the four TRMNL layouts (`markup`, `markup_half_horizontal`, `markup_half_vertical`, `markup_quadrant`).
5. **Configure.** *Configure* on the plugin in TRMNL opens `/trmnl/manage`, where you can switch that installation to another screen.
6. **Remove.** Uninstalling in TRMNL calls `/trmnl/uninstalled`, and Zendo forgets the installation. Settings → TRMNL displays lists every installation with its TRMNL account, screen and last fetch; **Disconnect** stops its access at once (then remove the plugin in TRMNL as well).

The screens are built in `server/trmnl-screens.ts` from the same rules as the Today and Week pages (`src/domain/selectors.ts`). They are black on white only, because the original TRMNL dithers grey, and they are in the app's language (Settings).

## Setup

### 1. Zendo

In the server's `.env` (hosted: the app's compose file):

```bash
ZENDO_TRMNL=1
ZENDO_OAUTH_USERS=you@example.com        # hosted: who may install (as signed in at the login proxy)
# ZENDO_TRMNL_ACCOUNTS=you@example.com   # TRMNL account e-mail(s); default: ZENDO_OAUTH_USERS
TZ=Europe/Berlin                          # "today" and "now" on the screens
```

After a restart, the log shows `TRMNL: https://zendo.example.com/trmnl`. Running locally without `ZENDO_PUBLIC_URL`, only a browser on the same machine may install, and any TRMNL account is accepted unless `ZENDO_TRMNL_ACCOUNTS` is set. TRMNL's servers must be able to reach Zendo, so a local Zendo needs a tunnel.

### 2. Login proxy (hosted)

TRMNL's servers call three paths without a browser session; the token protects them. The installation and configuration pages stay behind the login, because Zendo reads the signed-in e-mail from the proxy there.

| Path | Login proxy |
|---|---|
| `/trmnl/install`, `/trmnl/manage` | **behind** `forward_auth` |
| `/trmnl/installed`, `/trmnl/markup`, `/trmnl/uninstalled` | bypass, POST only (TRMNL never sends anything else) |

Caddy, inside the site block and before the login (next to the MCP routes, see [mcp.md](mcp.md#hosting-behind-caddy-and-oauth2-proxy)):

```caddy
@trmnl {
	method POST
	path /trmnl/installed /trmnl/markup /trmnl/uninstalled
}
handle @trmnl {
	reverse_proxy zendo:5174
}
```

Check afterwards (expect `401`, not a redirect to the login):

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://zendo.example.com/trmnl/markup
```

### 3. TRMNL

At https://trmnl.com/plugins/my/new (needs TRMNL's Developer Edition upgrade; *Developer Apps* under Account → Developer is something else, a sign-in for apps that control a TRMNL account). All fields are required:

| Field | Value |
|---|---|
| Name | Zendo |
| Description | Today's plan and the week (at most 35 characters) |
| Icon | `public/icon-512.png` from this repository |
| No Screen Padding | off |
| Category | Productivity |
| Supported Refresh Interval | every 15 minutes |
| Installation URL | `https://zendo.example.com/trmnl/install` |
| Installation Success Webhook URL | `https://zendo.example.com/trmnl/installed` |
| Plugin Management URL | `https://zendo.example.com/trmnl/manage` |
| Plugin Markup URL | `https://zendo.example.com/trmnl/markup` |
| Uninstallation Webhook URL | `https://zendo.example.com/trmnl/uninstalled` |
| Knowledge Base URL | a link to this page |

The plugin does not need to be published: *Install* tests it on your own account. Install it once per screen (hosted: press **Connect a TRMNL** in Zendo before each installation), give each installation a name (e.g. "Aufgaben", "Zeitplan", "Woche"), and add them to the playlist.

## Troubleshooting

| Symptom | Cause |
|---|---|
| The install page says the account may not connect | The signed-in e-mail is not in `ZENDO_OAUTH_USERS`. |
| The install page asks you to start in Zendo | The ten minutes are over or were used up. Settings → TRMNL displays → **Connect a TRMNL**, then reload the page. |
| "TRMNL did not accept the installation" | The code exchange at `trmnl.com/oauth/token` failed (see the server log). Press **Connect a TRMNL** again, then start the installation in TRMNL again. |
| The installation completes, but the screen shows an error | TRMNL's confirmation did not arrive or was refused. The server log names the TRMNL account if it is not in `ZENDO_TRMNL_ACCOUNTS`. TRMNL sends the confirmation only once: uninstall and install again. |
| `/trmnl/markup` redirects to the Microsoft login | The Caddy bypass above is missing. |
| The screen is a few minutes behind | TRMNL refreshes every 15 minutes at the fastest; the title bar shows when the screen was made ("As of …"). |
