# WhatsApp by QR on a server (DigitalOcean)

`apps/whatsapp` needs a machine that is always on. This is the whole move: nothing in the app changes, only two secrets of the API.

Not tested on a real server yet: no server was bought.

## Cost

| What | Price |
|---|---|
| Droplet, Basic 1 GB (Ubuntu 24.04) | about USD 6/month, seen 2026-12-31. Confirm it on the create screen. **Ask the owner before creating it** |
| Cloudflare Tunnel | $0 |
| Backups and snapshots | Extra cost: leave them off. They would also hold copies of the linked accounts |

Set a billing alert in DigitalOcean (Settings > Billing). A powered-off Droplet is still charged; only destroying it stops the cost.

Staging and production need separate services (own secret, own sessions). Use one server for each.

## Install

Example for staging. For production change `staging` to `production` and the host names.

1. Create the Droplet with your SSH key. In its firewall allow only SSH (22) inbound: the service opens no port.
2. Prepare the server:

   ```bash
   ssh root@IP "bash -s" < apps/whatsapp/deploy/setup.sh
   ```

3. Create `/etc/sale-comanda-whatsapp.env` on the server (`chmod 600`). For staging, take the secret and the server id from `apps/whatsapp/.env.staging`; for production, a new secret (`openssl rand -hex 32`):

   ```bash
   WHATSAPP_QR_SECRET=...
   SERVER_ID=staging-1
   API_URL=https://app-staging.salecomanda.com
   PORT=8790
   DATA_DIR=/var/lib/sale-comanda-whatsapp
   MAX_SESSIONS=10
   ```

4. Install the service:

   ```bash
   pnpm deploy:whatsapp root@IP
   ```

5. In Cloudflare (Zero Trust > Networks > Tunnels) create a tunnel, run on the server the `cloudflared service install <token>` command it shows, and add the public host name `wa-staging.salecomanda.com` -> `http://localhost:8790`. Check `https://wa-staging.salecomanda.com/health`.
6. Point the API to it, from `apps/api` (each command asks for the value):

   ```bash
   pnpm exec wrangler secret put WHATSAPP_QR_SECRET --env staging
   pnpm exec wrangler secret put WHATSAPP_QR_SERVERS --env staging
   ```

   `WHATSAPP_QR_SERVERS` is `[{"id":"staging-1","url":"https://wa-staging.salecomanda.com","capacity":10}]`. `id` and `capacity` must match `SERVER_ID` and `MAX_SESSIONS`.

After that do not run `pnpm whatsapp:staging` again: it points staging back to your computer.

## Moving the linked numbers

Simplest: each local scans again. To avoid it, keep the same `SERVER_ID`, stop the old service **first** (two copies of a session disconnect each other) and copy the `.db` files of its `DATA_DIR` to `/var/lib/sale-comanda-whatsapp`, owned by `whatsapp`, before starting the new one. Then delete the old copies: each file gives access to a WhatsApp account.

## Day to day

| Task | Command |
|---|---|
| Update | `pnpm deploy:whatsapp root@IP` (reconnects in seconds, nobody scans again) |
| Logs | `journalctl -u sale-comanda-whatsapp -f` |
| Restart | `systemctl restart sale-comanda-whatsapp` |
| Memory | `systemctl status sale-comanda-whatsapp` |

Measure the memory with real numbers linked before raising `MAX_SESSIONS` and `capacity`. At 80 % of the capacity the API logs an error. For more locals, resize the Droplet or add another server to `WHATSAPP_QR_SERVERS`: new locals go to the one with most room.
