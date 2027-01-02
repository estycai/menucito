# WhatsApp by QR on a server (DonWeb)

`apps/whatsapp` needs a machine that is always on. This is the whole move: nothing in the app changes, only two secrets of the API.

Production runs this way since 2027-01-02 (`production-1`, `wa.salecomanda.com`), after staging used the same server for its tests. Staging is back to `pnpm whatsapp:staging` on a computer ($0, only while it is open). The server is a DonWeb Cloud Server in Argentina. Argentina was chosen because the numbers are Argentine: linking them from another country may look suspicious to WhatsApp (community reports, nothing official). Any provider with Ubuntu 24.04 works the same.

## Cost

| What | Price |
|---|---|
| DonWeb Cloud Server, 1 vCPU, 1 GB, 10 GB (minimal Ubuntu 24.04) | $8.034 the first month, VAT included; list price $11.477/month. Paying 12 months together: $61.977. Seen 2027-01-02. **Ask the owner before buying or renewing** |
| Cloudflare Tunnel | $0 |
| Backups | The weekly one is included; Premium ones cost extra. They hold copies of the linked accounts |

The server is prepaid: if it is not renewed it can be cut off, and every linked number stops.

Staging and production need separate services (own secret, own sessions). Use one server for each.

## Install

Example for staging. For production change `staging` to `production` and the host names.

1. Create the server with your SSH key. DonWeb uses another SSH port, so give it a short name in `~/.ssh/config` and use that name below:

   ```
   Host sale-comanda-wa
     HostName <ip>
     Port <ssh port>
     User root
   ```

   On the server allow only SSH inbound (the service opens no port): `ufw default deny incoming; ufw limit <ssh port>/tcp; ufw enable; systemctl enable --now ufw` (without the last one DonWeb's image drops the rules on reboot). A wrong port locks you out; the provider's VNC console still works.
2. Prepare the server:

   ```bash
   ssh sale-comanda-wa "bash -s" < apps/whatsapp/deploy/setup.sh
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
   pnpm deploy:whatsapp sale-comanda-wa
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

Simplest: each local scans again. To avoid it, keep the same `SERVER_ID`, stop the old service **first** (two copies of a session disconnect each other) and copy the `.db` files **with their `.db-wal`** (after an unclean stop almost everything is there; not the `-shm`) of its `DATA_DIR` to `/var/lib/sale-comanda-whatsapp`, owned by `whatsapp`, before starting the new one. Then delete the old copies: each file gives access to a WhatsApp account.

## Day to day

| Task | Command |
|---|---|
| Update | `pnpm deploy:whatsapp sale-comanda-wa` (reconnects in seconds, nobody scans again) |
| Logs | `journalctl -u sale-comanda-whatsapp -f` |
| Restart | `systemctl restart sale-comanda-whatsapp` |
| Memory | `systemctl status sale-comanda-whatsapp` |

Measure the memory with real numbers linked before raising `MAX_SESSIONS` and `capacity`. At 80 % of the capacity the API logs an error. For more locals, resize the server or add another server to `WHATSAPP_QR_SERVERS`: new locals go to the one with most room.
