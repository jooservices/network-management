# Backup and restore

What to back up: **the database** and **the vault key (KEK)**. Both are needed: the database holds the passwords sealed with the
key. Never store the key next to the dump.

## Database

```
docker compose exec -T postgres pg_dump -U netmgmt -Fc netmgmt > netmgmt-$(date +%F).dump
```

After a successful backup tell the app, so Settings > System shows "last backup" and the dashboard can warn when it is old.
Use the API token of an Owner (Users & tokens > API tokens, permission `settings.write` is held by Owners):

```
curl -fsS -X POST https://<server>/api/v1/system/backup-heartbeat -H "Authorization: Bearer $NETMGMT_TOKEN"
```

## Restore

```
docker compose stop netmgmt
docker compose exec -T postgres dropdb -U netmgmt netmgmt && docker compose exec -T postgres createdb -U netmgmt netmgmt
docker compose exec -T postgres pg_restore -U netmgmt -d netmgmt < netmgmt-2026-11-02.dump
docker compose start netmgmt
```

Use the same KEK file that was in use when the dump was taken (or the one it was rotated to, see `vault.md`).
