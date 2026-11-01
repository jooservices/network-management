# Upgrade and roll back

1. **Back up first** (`backup.md`): a database dump and the KEK.
2. `docker compose pull netmgmt && docker compose up -d netmgmt`. Migrations run automatically at start; the old version stops
   after the new one is healthy (`GET /api/v1/health/ready`).
3. Check **Settings > About** for the new version and **Settings > System** for queue depth and lag.

## Roll back

Migrations only add things within a minor release. To go back: stop the container, restore the database dump taken in step 1,
start the previous image tag (`NETMGMT_IMAGE=ghcr.io/jooservices/network-management:<old tag> docker compose up -d`).
