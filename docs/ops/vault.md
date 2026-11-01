# The vault and its key

Every password, community string and API key is stored sealed (AES-256-GCM). Each secret has its own data key; a data key is
wrapped by the **KEK**, a 32-byte key read from the file named by `NETMGMT_KEK_FILE`. The key is never stored in the database.

* **Keep two copies of the KEK**, away from the server. If it is lost, stored credentials cannot be recovered; you re-enter them.
* **Rotate** when someone who could read the key file leaves: put the new key file beside the old one and run
  `netmgmt vault rotate-kek --old <file> --new <file>` (it re-wraps every secret in one transaction and can be repeated safely), then
  point `NETMGMT_KEK_FILE` at the new file and restart. Settings > Vault shows the key id and how many secrets still use an old key.
* **Revealing** a secret needs the permission, a written reason and a fresh authenticator code; every reveal is in the audit log
  (never the secret itself).
