# Install

Network Management is one container (the Go server with the web app inside) and a PostgreSQL 18 database. It only reads from
your devices. Nothing else is required.

## 1. Prepare the secrets (once)

```bash
cd deploy/prod
mkdir -p secrets && chmod 700 secrets
openssl rand -base64 32 > secrets/db_password
printf 'postgres://netmgmt:%s@postgres:5432/netmgmt?sslmode=disable' "$(cat secrets/db_password)" > secrets/database_url
```

The **vault key (KEK)** protects every stored password. Create it once and keep a copy somewhere that is NOT the same machine
(a password manager or a printed envelope). Without it the stored credentials cannot be opened. See `vault.md`.

```bash
docker run --rm ghcr.io/jooservices/network-management:latest /netmgmt kek create > secrets/kek   # or: openssl rand -base64 32 | tr -d '\n' > secrets/kek
chmod 600 secrets/*
```

## 2. Start

```bash
docker compose up -d
docker compose logs netmgmt | grep "Setup token"
```

The database schema is created on first start. The first start prints a **setup token** in the log.

## 3. First run

Open `http://<server>:8080`. The setup wizard asks for the setup token, your organisation, the Owner account and an authenticator
app (two-factor sign-in is required for Owners and Operators). Save the ten recovery codes it shows once.

If the token is lost: `docker compose exec netmgmt /netmgmt setup token` prints a new one while no Owner exists.

## 4. Add devices

Sign in, then either add a device by hand (Inventory), or open **Discovery**, add a target network and press *Run now*.
Reviewed devices appear in the inventory; their status (online, degraded, offline) updates every 30 seconds.

## Ports

| Port | What | Expose it? |
|---|---|---|
| 8080 | web app and API | behind your reverse proxy with TLS |
| 9464 | Prometheus metrics (`/metrics`) | internal network only |

Put a reverse proxy with TLS in front of 8080. Set the proxy to forward the `Origin` and `Host` headers unchanged (live updates
use a WebSocket at `/api/v1/ws` and check the origin).

## Capabilities (ICMP)

The service checks whether a device is up with ICMP echo, which needs a raw socket. The image does not run as root: the file
`/netmgmt` carries the Linux file capability `cap_net_raw+ep`, so the non-root user may open the socket.

- Run the container with `NET_RAW`: `cap_add: [NET_RAW]` in Compose (the production file does), `--cap-add NET_RAW` with
  `docker run`. Docker adds it by default.
- If you drop capabilities (`cap_drop: [ALL]` or `--cap-drop NET_RAW`) you must add `NET_RAW` back. Linux refuses to start a
  program whose file capability is not in the container's capability set, so without it the **whole binary fails to start**
  (`exec /netmgmt: operation not permitted`), not only the ICMP checks.
- Check it: `docker run --rm --network host --cap-add NET_RAW <image> diag icmp <ip>` prints `reply from <ip>: time=... ms`;
  `make image-icmp-test IMAGE=<image>` runs both the success and the failure case. `diag icmp` changes nothing on the device.
- A binary run directly on a host (not in the image) needs the same capability, for example
  `sudo setcap cap_net_raw+ep ./netmgmt`, or it runs as root.

## Sample data

For a trial install only: `docker compose exec netmgmt /netmgmt seed sample-lab` loads 23 fictional devices (refused when
`NETMGMT_ENV=production`; set it to `develop` for a trial).
