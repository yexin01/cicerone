# Live smoke checks

Small scripts that call the real providers with your own keys. They are not part of the test
suite (tests never touch the network) and are meant to be run by hand after configuring `.env`:

```
node --env-file-if-exists=.env scripts/smoke/<name>.ts
```

Each script prints what it checked, skips providers that are not configured, and exits with a
non-zero status only when a configured provider misbehaves.
